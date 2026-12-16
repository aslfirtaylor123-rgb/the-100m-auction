@echo off
title Football Chain - build the full database
cd /d "%~dp0"
echo Downloading every club and player in the leagues from Wikidata.
echo This takes about 1 to 2 hours. Leave this window open and keep the computer awake.
echo If it stops, just run this again: it carries on where it left off.
echo.
node tools\build-db.js
echo.
echo When it says Done, upload server\data\generated\world.json.gz to GitHub.
pause
