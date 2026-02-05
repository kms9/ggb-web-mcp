
const { spawn } = require('child_process');
const path = require('path');

// Path to the compiled CLI entry point
const cliPath = path.join(__dirname, 'dist', 'cli.js');

// Start the server process
const server = spawn('node', [cliPath], {
  stdio: ['inherit', 'inherit', 'inherit'], // Inherit stdio for MCP communication
  env: process.env // Pass environment variables
});

server.on('close', (code) => {
  process.exit(code);
});
