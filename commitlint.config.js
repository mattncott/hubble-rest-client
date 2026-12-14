/** Conventional Commits: release-please derives the next semver from these messages. */
export default {
  extends: ['@commitlint/config-conventional'],
  // Dependabot bodies carry long release-note lines that break body-max-line-length.
  ignores: [(message) => /^Signed-off-by: dependabot\[bot\]/m.test(message)],
};
