' Starts launch.js with no console window (the shortcut runs this through wscript).
Set fso = CreateObject("Scripting.FileSystemObject")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
CreateObject("WScript.Shell").Run "node """ & dir & "\launch.js""", 0, False
