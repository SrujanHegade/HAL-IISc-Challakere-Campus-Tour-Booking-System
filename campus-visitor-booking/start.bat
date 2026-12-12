@echo off
title Campus Visitor Booking Server
echo Starting Campus Visitor Booking & School Free-Entry System on http://localhost:3090 ...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0server.ps1" -Port 3090
pause
