@echo off
rem R.E.N.T - open the settings for backing up the cloud data to this computer. Double-click to run.
cd /d "%~dp0"
start "" powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File scripts\open-cloud-backup.ps1
