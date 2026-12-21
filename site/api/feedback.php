<?php
/**
 * 官网反馈接口：校验后通过 SMTP 直接发送邮件，不落库。
 * 依赖同目录下的 feedback.config.php（不入库），或在环境变量中提供 FEEDBACK_SMTP_*。
 */

declare(strict_types=1);

date_default_timezone_set('Asia/Shanghai');

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');

if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') {
    respond(405, false, '仅支持 POST 请求');
}

$config = load_config();
if ($config === null) {
    respond(503, false, '反馈通道尚未配置，请稍后再试');
}

$payload = read_payload();
$message = trim((string)($payload['message'] ?? ''));
$email = trim((string)($payload['email'] ?? ''));
$type = (string)($payload['type'] ?? 'other');
$honeypot = trim((string)($payload['website'] ?? ''));

// 机器人通常会自动填写隐藏字段
if ($honeypot !== '') {
    respond(200, true, '已收到');
}

$messageLength = function_exists('mb_strlen') ? mb_strlen($message, 'UTF-8') : strlen($message);
if ($messageLength < 5 || $messageLength > 2000) {
    respond(422, false, '反馈内容需为 5–2000 字');
}
if ($email !== '' && (mb_strlen($email, 'UTF-8') > 120 || !filter_var($email, FILTER_VALIDATE_EMAIL))) {
    respond(422, false, '邮箱格式不正确');
}

$typeLabels = [
    'issue' => '问题反馈',
    'idea' => '功能建议',
    'privacy' => '隐私与数据',
    'other' => '其他',
];
if (!isset($typeLabels[$type])) {
    $type = 'other';
}

$ip = client_ip();
if (!allow_request($ip)) {
    respond(429, false, '提交过于频繁，请十分钟后再试');
}

$subject = ($config['subject_prefix'] ?? '[票夹管家反馈]') . $typeLabels[$type];
$body = implode("\n", [
    '票夹管家官网收到一条新反馈',
    '',
    '类型：' . $typeLabels[$type],
    '邮箱：' . ($email !== '' ? $email : '未填写'),
    '时间：' . date('Y-m-d H:i:s') . ' (' . date_default_timezone_get() . ')',
    'IP：' . $ip,
    '页面：' . (string)($payload['page'] ?? ''),
    '',
    '------------------------------',
    $message,
]);

$error = '';
if (!smtp_send($config, $subject, $body, $email, $error)) {
    error_log('[feedback] send failed: ' . $error);
    respond(502, false, '邮件发送失败，请稍后重试');
}

respond(200, true, '已收到');

function respond(int $status, bool $ok, string $message): void
{
    http_response_code($status);
    echo json_encode(['ok' => $ok, 'message' => $message], JSON_UNESCAPED_UNICODE);
    exit;
}

function load_config(): ?array
{
    $file = __DIR__ . '/feedback.config.php';
    $config = is_file($file) ? require $file : [];
    if (!is_array($config)) {
        $config = [];
    }
    $envMap = [
        'smtp_host' => 'FEEDBACK_SMTP_HOST',
        'smtp_port' => 'FEEDBACK_SMTP_PORT',
        'smtp_secure' => 'FEEDBACK_SMTP_SECURE',
        'smtp_user' => 'FEEDBACK_SMTP_USER',
        'smtp_pass' => 'FEEDBACK_SMTP_PASS',
        'from' => 'FEEDBACK_FROM',
        'from_name' => 'FEEDBACK_FROM_NAME',
        'to' => 'FEEDBACK_TO',
    ];
    foreach ($envMap as $key => $env) {
        $value = getenv($env);
        if ($value !== false && $value !== '') {
            $config[$key] = $value;
        }
    }
    foreach (['smtp_host', 'smtp_user', 'smtp_pass', 'from', 'to'] as $required) {
        if (empty($config[$required])) {
            return null;
        }
    }
    $config['smtp_port'] = (int)($config['smtp_port'] ?? 465);
    $config['smtp_secure'] = strtolower((string)($config['smtp_secure'] ?? 'ssl'));
    $config['from_name'] = (string)($config['from_name'] ?? '票夹管家官网');
    $config['subject_prefix'] = (string)($config['subject_prefix'] ?? '[票夹管家反馈]');
    return $config;
}

function read_payload(): array
{
    $raw = file_get_contents('php://input') ?: '';
    $contentType = strtolower((string)($_SERVER['CONTENT_TYPE'] ?? ''));
    if (strpos($contentType, 'application/json') !== false) {
        $data = json_decode($raw, true);
        return is_array($data) ? $data : [];
    }
    return is_array($_POST) ? $_POST : [];
}

function client_ip(): string
{
    $forwarded = (string)($_SERVER['HTTP_X_FORWARDED_FOR'] ?? '');
    $candidate = $forwarded !== '' ? trim(explode(',', $forwarded)[0]) : (string)($_SERVER['REMOTE_ADDR'] ?? '');
    return filter_var($candidate, FILTER_VALIDATE_IP) ? $candidate : 'unknown';
}

/** 同一 IP 十分钟内最多 3 次，避免表单被滥用。 */
function allow_request(string $ip): bool
{
    $file = sys_get_temp_dir() . '/tk-feedback-' . sha1($ip) . '.json';
    $now = time();
    $handle = @fopen($file, 'c+');
    if ($handle === false) {
        return true;
    }
    $allowed = true;
    if (flock($handle, LOCK_EX)) {
        $raw = stream_get_contents($handle);
        $times = json_decode((string)$raw, true);
        $times = is_array($times) ? array_values(array_filter($times, static function ($t) use ($now) {
            return is_int($t) && $t > $now - 600;
        })) : [];
        if (count($times) >= 3) {
            $allowed = false;
        } else {
            $times[] = $now;
            ftruncate($handle, 0);
            rewind($handle);
            fwrite($handle, json_encode($times));
            fflush($handle);
        }
        flock($handle, LOCK_UN);
    }
    fclose($handle);
    return $allowed;
}

function smtp_send(array $config, string $subject, string $body, string $replyTo, string &$error): bool
{
    $host = (string)$config['smtp_host'];
    $port = (int)$config['smtp_port'];
    $secure = (string)$config['smtp_secure'];
    $remote = ($secure === 'ssl' ? 'ssl://' : '') . $host . ':' . $port;

    $context = stream_context_create(['ssl' => ['verify_peer' => true, 'verify_peer_name' => true]]);
    $socket = @stream_socket_client($remote, $errno, $errstr, 15, STREAM_CLIENT_CONNECT, $context);
    if ($socket === false) {
        $error = 'connect ' . $errno . ' ' . $errstr;
        return false;
    }
    stream_set_timeout($socket, 15);

    $read = static function (array $expect) use ($socket, &$error): bool {
        $lines = [];
        while (($line = fgets($socket, 1024)) !== false) {
            $lines[] = rtrim($line, "\r\n");
            if (strlen($line) < 4 || $line[3] === ' ') {
                break;
            }
        }
        if ($lines === []) {
            $error = 'empty response';
            return false;
        }
        $code = (int)substr((string)end($lines), 0, 3);
        if (!in_array($code, $expect, true)) {
            $error = implode(' | ', $lines);
            return false;
        }
        return true;
    };
    $write = static function (string $command) use ($socket): void {
        fwrite($socket, $command . "\r\n");
    };

    if (!$read([220])) {
        fclose($socket);
        return false;
    }
    $hostname = (string)($_SERVER['SERVER_NAME'] ?? 'localhost');
    $write('EHLO ' . $hostname);
    if (!$read([250])) {
        fclose($socket);
        return false;
    }
    if ($secure === 'tls') {
        $write('STARTTLS');
        if (!$read([220]) || !@stream_socket_enable_crypto($socket, true, STREAM_CRYPTO_METHOD_TLS_CLIENT)) {
            $error = $error !== '' ? $error : 'starttls failed';
            fclose($socket);
            return false;
        }
        $write('EHLO ' . $hostname);
        if (!$read([250])) {
            fclose($socket);
            return false;
        }
    }
    $write('AUTH LOGIN');
    if (!$read([334])) {
        fclose($socket);
        return false;
    }
    $write(base64_encode((string)$config['smtp_user']));
    if (!$read([334])) {
        fclose($socket);
        return false;
    }
    $write(base64_encode((string)$config['smtp_pass']));
    if (!$read([235])) {
        fclose($socket);
        return false;
    }

    $from = (string)$config['from'];
    $write('MAIL FROM:<' . $from . '>');
    if (!$read([250])) {
        fclose($socket);
        return false;
    }
    $write('RCPT TO:<' . (string)$config['to'] . '>');
    if (!$read([250, 251])) {
        fclose($socket);
        return false;
    }
    $write('DATA');
    if (!$read([354])) {
        fclose($socket);
        return false;
    }

    $headers = [
        'Date: ' . date('r'),
        'From: =?UTF-8?B?' . base64_encode((string)$config['from_name']) . '?= <' . $from . '>',
        'To: <' . (string)$config['to'] . '>',
        'Subject: =?UTF-8?B?' . base64_encode($subject) . '?=',
        'Message-ID: <' . bin2hex(random_bytes(8)) . '@' . $hostname . '>',
        'MIME-Version: 1.0',
        'Content-Type: text/plain; charset=UTF-8',
        'Content-Transfer-Encoding: base64',
    ];
    if ($replyTo !== '' && filter_var($replyTo, FILTER_VALIDATE_EMAIL)) {
        $headers[] = 'Reply-To: <' . $replyTo . '>';
    }
    $data = implode("\r\n", $headers) . "\r\n\r\n" . chunk_split(base64_encode($body), 76, "\r\n");
    fwrite($socket, $data . "\r\n.\r\n");
    if (!$read([250])) {
        fclose($socket);
        return false;
    }
    $write('QUIT');
    fclose($socket);
    return true;
}
