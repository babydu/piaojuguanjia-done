import crypto from 'crypto';

export function generateAliyunSignature(
  accessKeyId: string,
  accessKeySecret: string,
  action: string,
  params: Record<string, any>,
): { url: string; body: string; headers: Record<string, string> } {
  const endpoint = 'dypnsapi.aliyuncs.com';
  const version = '2017-05-25';
  const timestamp = new Date().toISOString().replace(/\.\d{3}/, '');
  const nonce = crypto.randomUUID();
  const allParams: Record<string, any> = {
    Action: action,
    Version: version,
    Format: 'JSON',
    AccessKeyId: accessKeyId,
    SignatureMethod: 'HMAC-SHA1',
    SignatureVersion: '1.0',
    SignatureNonce: nonce,
    Timestamp: timestamp,
    ...params,
  };
  const canonicalizedQueryString = Object.keys(allParams)
    .sort()
    .map((key) => `${encodeURIComponent(key)}=${encodeURIComponent(allParams[key])}`)
    .join('&');
  const stringToSign = `POST&${encodeURIComponent('/')}&${encodeURIComponent(canonicalizedQueryString)}`;
  const signature = crypto.createHmac('sha1', `${accessKeySecret}&`).update(stringToSign).digest('base64');
  return {
    url: `https://${endpoint}/`,
    body: `Signature=${encodeURIComponent(signature)}&${canonicalizedQueryString}`,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
  };
}
