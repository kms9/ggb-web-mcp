
const fs = require('fs');
const path = require('path');

function copyDir(src, dest) {
    fs.mkdirSync(dest, { recursive: true });
    let entries = fs.readdirSync(src, { withFileTypes: true });

    for (let entry of entries) {
        let srcPath = path.join(src, entry.name);
        let destPath = path.join(dest, entry.name);

        if (entry.isDirectory()) {
            copyDir(srcPath, destPath);
        } else {
            fs.copyFileSync(srcPath, destPath);
        }
    }
}

const srcDir = path.join(__dirname, 'src', 'web', 'public');
const destDir = path.join(__dirname, 'dist', 'web', 'public');

if (fs.existsSync(srcDir)) {
    console.log(`Copying static files from ${srcDir} to ${destDir}...`);
    copyDir(srcDir, destDir);
    console.log('Static files copied successfully.');
} else {
    console.warn(`Source directory ${srcDir} does not exist. Skipping copy.`);
}
