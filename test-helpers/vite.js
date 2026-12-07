const [major, minor] = process.versions.node.split('.').map(Number);
const supportsVite7Plus = major > 20 || (major === 20 && minor >= 19);
const vitePkg =
  process.env.IHVARP_VITE || (supportsVite7Plus ? 'vite' : 'vite6');

module.exports = {
  vite: require(vitePkg),
  vitePkg,
  supportsVite7Plus
};
