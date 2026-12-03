Set shell = CreateObject("Wscript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
q = Chr(34)
shell.Run "node.exe " & q & scriptDir & "\svc-hub.js" & q, 0, False
shell.Run "pythonw.exe " & q & scriptDir & "\svc-hub-float.py" & q, 0, False
