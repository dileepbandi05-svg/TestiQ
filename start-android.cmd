@echo off
title TEST IQ - Android
node "%~dp0scripts\android.mjs" %*
if errorlevel 1 pause
