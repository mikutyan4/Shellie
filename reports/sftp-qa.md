# SFTP and VS Code test report

**Passed.** The test used a disposable Shellie instance with eight simulated H100s. VS Code 1.151.1 ran under Xvfb on Linux with a temporary profile. SSHFS 3.7.3 mounted the guest home through the instance's SFTP subsystem. The test workspace was controlled and trusted for the automated run. No personal editor settings or system packages were changed.

## Editor and terminal

1. VS Code opened the generated workspace, created a Python source file, and saved two edits through the editor API. A separate OpenSSH connection read each version byte for byte.
2. VS Code renamed the file to `workspace/main.py`. The test verified that the default workspace terminal launched `/usr/bin/ssh` before sending commands.
3. The terminal ran `cd workspace` followed by `python3 main.py > output.txt`. The source contained `print("VS Code save 2")`. Both the VS Code filesystem API and a separate SSH connection returned `VS Code save 2` with a trailing newline.
4. Another terminal write appeared in the editor's filesystem. A separate virtual PyTorch script used the local model and printed `Devices: 8`, matching the instance profile. Script results are simulated.
5. The workspace unmounted cleanly. The live panel's connection details were checked at desktop and mobile widths. The live instance kept its SSH port and host fingerprint. Its SFTP home was verified without creating test files there.

## Discrepancies corrected

- OpenSSH initially waited after batch transfers. Shellie now closes the subsystem on EOF.
- SSHFS looked up a newly opened file before the first write. The creating SFTP connection can now see the provisional entry while other clients continue to see the last complete save.
- The first simulated Python redirect left no result file. Shellie now interprets simple print scripts directly and captures standard output for supported model-backed script redirects in the virtual filesystem.
- An oversized save through SSHFS returned an error and left the previous file intact.

## Regression coverage

All 26 automated tests passed with `npm test`. Tests include password and key authentication, OpenSSH SFTP transfers, a UTF-8 character split across packets, atomic replacement, directory moves, stale writes, virtual path boundaries and reading an MCP edit through SFTP after restarting the server. Real VS Code and SSHFS were checked separately. The automated suite does not require either application.
