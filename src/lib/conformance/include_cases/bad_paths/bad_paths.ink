// INCLUDE case (frozen, see ../expected.json): every INCLUDE below is refused
// for the FORM of its path, before the disk is touched. Nothing is read.
VAR _agentic_ink_schema = "2.0"

INCLUDE
INCLUDEparts/a.ink
INCLUDE "parts/a.ink"
INCLUDE parts\a.ink
INCLUDE \\server\share\a.ink
INCLUDE /etc/hosts.ink
INCLUDE ~/a.ink
INCLUDE C:/stories/a.ink
INCLUDE parts/a.ink/
INCLUDE ../other/a.ink
INCLUDE parts/../../a.ink
INCLUDE ./parts/a.ink
INCLUDE .hidden/a.ink
INCLUDE parts/my file.ink
INCLUDE parts/café.ink
INCLUDE parts/a.ink.
INCLUDE parts/a.txt
INCLUDE parts/A.INK
INCLUDE con.ink
INCLUDE parts/NUL.backup.ink
INCLUDE a/b/c/d/e/f.ink
INCLUDE bad_paths.ink
INCLUDE main.ink
INCLUDE Story.ink

-> start

=== start ===
Never reached.
-> END
