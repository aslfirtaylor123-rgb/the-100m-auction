@echo off
title Football Chain - test the database download
cd /d "%~dp0"
echo Quick test: downloads a few clubs from Wikidata to check everything works (about a minute).
echo.
node tools\build-db.js --sample
echo.
echo Copy everything above (or take a screenshot) and send it to Claude.
pause
