const testFileNamePatterns = [
  /\.(test|spec)\.(c|m)?[jt]sx?$/,
  /_test\.go$/,
  /^test_.+\.py$/,
  /_test\.py$/,
];

export function isTestFile(filePath: string): boolean {
  const fileName = filePath.slice(filePath.lastIndexOf("/") + 1).toLowerCase();
  return testFileNamePatterns.some((pattern) => pattern.test(fileName));
}
