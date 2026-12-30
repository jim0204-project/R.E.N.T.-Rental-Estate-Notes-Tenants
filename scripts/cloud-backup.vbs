' R.E.N.T - run scripts\cloud-backup.js without showing a window (used by the daily scheduled task).
Option Explicit
Dim shell, fso, dir
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
WScript.Quit shell.Run("node """ & dir & "\cloud-backup.js""", 0, True)
