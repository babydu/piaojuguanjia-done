const fs = require('fs');
const path = require('path');

const packageRoot = path.dirname(require.resolve('rn-mlkit-ocr/package.json'));
const modulePath = path.join(
  packageRoot,
  'android/src/main/java/com/rnmlkitocr/RnMlkitOcrModule.kt',
);
let source = fs.readFileSync(modulePath, 'utf8');

const structuredResult = 'val result = convertTextToWritableMap(text)';
if (source.includes(structuredResult)) {
  source = source.replace(
    structuredResult,
    'val result = Arguments.createMap()\n            result.putString("text", text.text)',
  );
}

const failureHandler = /\.addOnFailureListener\s*\{\s*e\s*->\s*promise\.reject\("ERR_OCR", e\.message \?: "OCR failed", e\)\s*\}/;
if (!source.includes('.addOnCompleteListener { recognizer.close() }')) {
  const failureHandlerMatch = source.match(failureHandler);
  if (!failureHandlerMatch) {
    throw new Error('Unsupported rn-mlkit-ocr Android source layout');
  }
  source = source.replace(
    failureHandler,
    `${failureHandlerMatch[0]}
          .addOnCompleteListener { recognizer.close() }`,
  );
}

const imageLoaderStart = '  private fun loadImage(context: Context, uri: String): InputImage? {';
const imageLoaderEnd = '\n  private fun downloadBitmap(urlString: String): Bitmap? {';
const safeImageLoader = `  private fun loadImage(context: Context, uri: String): InputImage? {
    val parsedUri = Uri.parse(uri)
    if (parsedUri.scheme == "http" || parsedUri.scheme == "https") {
      return null
    }

    return try {
      val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
      context.contentResolver.openInputStream(parsedUri)?.use { stream ->
        BitmapFactory.decodeStream(stream, null, bounds)
      }
      if (bounds.outWidth <= 0 || bounds.outHeight <= 0) {
        return null
      }

      var sampleSize = 1
      while (bounds.outWidth / sampleSize > 1600 || bounds.outHeight / sampleSize > 1600) {
        sampleSize *= 2
      }
      val decodeOptions = BitmapFactory.Options().apply { inSampleSize = sampleSize }
      val bitmap = context.contentResolver.openInputStream(parsedUri)?.use { stream ->
        BitmapFactory.decodeStream(stream, null, decodeOptions)
      } ?: return null
      InputImage.fromBitmap(bitmap, 0)
    } catch (_: Exception) {
      null
    }
  }
`;

const imageLoaderStartIndex = source.indexOf(imageLoaderStart);
const imageLoaderEndIndex = source.indexOf(imageLoaderEnd);
if (imageLoaderStartIndex === -1 || imageLoaderEndIndex === -1) {
  throw new Error('Unsupported rn-mlkit-ocr image loader layout');
}
source = `${source.slice(0, imageLoaderStartIndex)}${safeImageLoader}${source.slice(imageLoaderEndIndex)}`;

fs.writeFileSync(modulePath, source);
