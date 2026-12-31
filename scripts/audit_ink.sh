#!/bin/sh
# Beat+prose shared-segment audit for Ink stories.
# The engine plays a # beat: and authored prose that share a pause segment in
# document order, one tap per piece — legal, but every flagged site costs the
# player an extra tap, and MONOLOGUE beats are not covered (they still
# clobber). Review each finding: confirm the tap is intended, and that the
# scene isn't a # type: monologue.
#
# Usage:
#   scripts/audit_ink.sh                       # audit every story (strict)
#   scripts/audit_ink.sh stories/foo/foo.ink   # audit one file (strict)
#   scripts/audit_ink.sh --warn                # report but always exit 0
#
# Exit code 1 if any site is found (unless --warn). For any story YOU created
# or edited, run this strict on that file and either keep it clean or mark
# each intended site with the opt-in comment below.
#
# Intentional sites: a segment that DELIBERATELY pairs a beat with prose
# (e.g. the rules-briefing shape: a generated list,
# then an authored follow-up on the next tap) is suppressed by putting this
# comment anywhere inside the segment (before its `...` / choice / next
# scene header):
#
#   // audit-ok: beat-prose
#
# The marker is per-segment and resets at every segment boundary — it never
# blankets a whole file. Monologue segments should never carry it (they
# still clobber).
#
# Conversation segments are never flagged (Agentic Ink 1.13): when a
# segment's own tags declare a conversation (# max_exchanges: above 0 or
# infinite, or # llm_scoring: true), its prose is the narration around the
# player's turn — closing narration plays after the conversation — which is
# intended. Do NOT add a `...` to "fix" that: it would move the pause, not
# remove a tap.

# One awk process for the whole file list: a process per file costs well over a
# tenth of a second under Git's shell on Windows on Arm. FNR==1 starts a file.
audit_files() {
  awk 'FNR==1{flush();scene="";b=0;p=0;ok=0;c=0;fname=FILENAME}
/^(===|=) /{flush();scene=$0;next}
/^# beat:/{if(!b){b=1;bl=FNR}}
{l=$0;sub(/^[[:space:]]+/,"",l);
 if(l~/\/\/[[:space:]]*audit-ok:[[:space:]]*beat-prose/){ok=1;next}
 if(l==""||l~/^\/\//)next;
 if(l=="..."){if(b&&p&&!ok&&!c)print fname" "scene": beat+prose segment beat@"bl" prose@"pl;b=0;p=0;ok=0;c=0;next}
 if(l~/^[+*]/){b=0;p=0;ok=0;c=0;next}
 if(l~/^#[[:space:]]*max_exchanges:[[:space:]]*(infinite|[1-9])/||l~/^#[[:space:]]*llm_scoring:[[:space:]]*true/)c=1;
 if(l~/^#/||l~/^-/||l~/^~/||l~/^\{/||l~/^\}/||l~/^VAR /||l~/^CONST /||l~/^LIST /||l~/^STORY_STAT /||l=="*/")next;
 if(!p){p=1;pl=FNR}}
 function flush(){if(scene&&b&&p&&!ok&&!c)print fname" "scene": beat+prose segment beat@"bl" prose@"pl;b=0;p=0;ok=0;c=0}
 END{flush()}' "$@"
}

warn_only=0
if [ "$1" = "--warn" ]; then
  warn_only=1
  shift
fi

status=0
if [ "$#" -eq 0 ]; then
  files=$(find stories -mindepth 2 -name '*.ink' -not -path '*/characters/*')
  set -- $files
fi

# With no file at all, awk would wait on stdin.
if [ "$#" -gt 0 ]; then
  # awk fails on a file it cannot read: that is not a clean audit.
  out=$(audit_files "$@") || exit 2
  if [ -n "$out" ]; then
    echo "$out"
    status=1
  fi
fi

if [ "$status" -eq 0 ]; then
  echo "audit_ink: no beat+prose shared segments found."
elif [ "$warn_only" -eq 1 ]; then
  echo "audit_ink: findings above are informational (--warn mode); each site costs a tap — confirm intent, and check none are monologues."
  exit 0
fi
exit $status
