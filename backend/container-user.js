const fs = require('node:fs');

// Railway can mount the data volume as root. Initialize the mount before loading app code.
if (process.getuid?.() === 0) {
  fs.chownSync('/data', 1000, 1000);
  process.setgroups([]);
  process.setgid('node');
  process.setuid('node');
  if (process.getuid() !== 1000) throw new Error('Could not drop container privileges');
}
