const {
  withAppBuildGradle,
  withGradleProperties,
  withProjectBuildGradle,
} = require('@expo/config-plugins');

const CONFIG_START = '// --- RN-MLKIT-OCR CONFIG START ---';
const CONFIG_END = '// --- RN-MLKIT-OCR CONFIG END ---';
const CODEGEN_START = '// --- RN-MLKIT-OCR CODEGEN START ---';
const CODEGEN_END = '// --- RN-MLKIT-OCR CODEGEN END ---';
const BUNDLE_START = '// --- EXPO BUNDLE ROOT START ---';
const BUNDLE_END = '// --- EXPO BUNDLE ROOT END ---';
const ENTRY_START = '// --- EXPO PROJECT ENTRY START ---';
const ENTRY_END = '// --- EXPO PROJECT ENTRY END ---';

function setGradleProperty(properties, key, value) {
  const existingProperty = properties.find(property => property.key === key);

  if (existingProperty) {
    existingProperty.value = value;
    return;
  }

  properties.push({ type: 'property', key, value });
}

function withAndroidMlKitOcr(config) {
  config = withGradleProperties(config, gradleConfig => {
    // Reanimated 4 requires the React Native new architecture.
    setGradleProperty(gradleConfig.modResults, 'newArchEnabled', 'true');
    return gradleConfig;
  });

  config = withAppBuildGradle(config, gradleConfig => {
    if (gradleConfig.modResults.language !== 'groovy') {
      return gradleConfig;
    }

    const bundleBlock = `
${BUNDLE_START}
    // Keep Metro scoped to the Expo client inside this workspace.
    nodeExecutableAndArgs = ["env", "EXPO_NO_METRO_WORKSPACE_ROOT=1", "node"]
${BUNDLE_END}`;
    const contents = gradleConfig.modResults.contents;
    gradleConfig.modResults.contents = contents.includes(BUNDLE_START)
      ? contents.replace(
          new RegExp(`${BUNDLE_START}[\\s\\S]*?${BUNDLE_END}`),
          bundleBlock,
        )
      : contents.replace(
          'react {',
          `react {\n${bundleBlock}`,
        );

    const entryBlock = `${ENTRY_START}
    // Keep the bundle entry inside the project when dependencies are linked.
    entryFile = file("../../index.js")
${ENTRY_END}`;
    const updatedContents = gradleConfig.modResults.contents;
    const generatedEntryPattern = / {4}entryFile = file\(\["node", "-e", "require\('expo\/scripts\/resolveAppEntry'\)"[\s\S]*?\n/;
    gradleConfig.modResults.contents = updatedContents.includes(ENTRY_START)
      ? updatedContents.replace(
          new RegExp(`${ENTRY_START}[\\s\\S]*?${ENTRY_END}`),
          entryBlock,
        )
      : updatedContents.replace(generatedEntryPattern, `${entryBlock}\n`);
    return gradleConfig;
  });

  return withProjectBuildGradle(config, gradleConfig => {
    if (gradleConfig.modResults.language !== 'groovy') {
      return gradleConfig;
    }

    const legacyBundleBlock = new RegExp(
      `\\n?${BUNDLE_START}[\\s\\S]*?${BUNDLE_END}\\n?`,
    );
    gradleConfig.modResults.contents = gradleConfig.modResults.contents.replace(
      legacyBundleBlock,
      '\n',
    );

    const models = '["latin", "chinese"]';
    const block = `${CONFIG_START}\n        ocrModels = ${models}\n        ocrUseBundled = true\n        ${CONFIG_END}`;
    const contents = gradleConfig.modResults.contents;
    if (contents.includes(CONFIG_START)) {
      gradleConfig.modResults.contents = contents.replace(
        new RegExp(`${CONFIG_START}[\\s\\S]*?${CONFIG_END}`),
        block,
      );
    } else if (contents.includes('ext {')) {
      gradleConfig.modResults.contents = contents.replace('ext {', `ext {\n        ${block}`);
    } else {
      gradleConfig.modResults.contents = `${contents}\nbuildscript {\n    ext {\n        ${block}\n    }\n}\n`;
    }
    const codegenBlock = `
${CODEGEN_START}
subprojects { subproject ->
    if (subproject.name == 'rn-mlkit-ocr') {
        subproject.tasks.configureEach { task ->
            if (task.name.startsWith('generateCodegen')) {
                task.enabled = false
            }
        }
    }
}
${CODEGEN_END}
`;
    const updatedContents = gradleConfig.modResults.contents;
    gradleConfig.modResults.contents = updatedContents.includes(CODEGEN_START)
      ? updatedContents.replace(
          new RegExp(`${CODEGEN_START}[\\s\\S]*?${CODEGEN_END}`),
          codegenBlock.trim(),
        )
      : `${updatedContents}\n${codegenBlock}`;

    return gradleConfig;
  });
}

module.exports = withAndroidMlKitOcr;
