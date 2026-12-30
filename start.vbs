' Apartment Manager - one-click background launcher
' Double-click to start the system in background (no CMD window).
Option Explicit
Dim shell, fso, root, cmd
Set shell = CreateObject("Wscript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
root = fso.GetParentFolderName(WScript.ScriptFullName)
cmd = "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & root & "\scripts\start-background.ps1"""
' 0 = hidden window, False = do not wait
shell.Run cmd, 0, False
