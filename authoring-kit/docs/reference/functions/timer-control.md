<!-- keywords: cancel countdown, player made it in time, pause the timer, freeze the countdown, resume the timer, unpause the countdown, stop the countdown, kill the timer from logic -->

# timer control

**Showcase example:** `stories/_showcase/wings/timing.ink`

## `timer_cancel()`

Cancel the active timer silently (no fail divert fires).

- **Call as:** `~ timer_cancel()`

**Related:** [`# timer:`](../tags/timer.md), [`timer_stop()`](timer-control.md)

## `timer_pause()`

Pause the active timer's countdown.

- **Call as:** `~ timer_pause()`

**Related:** [`timer_resume()`](timer-control.md)

## `timer_resume()`

Resume a paused timer.

- **Call as:** `~ timer_resume()`

**Related:** [`timer_pause()`](timer-control.md)

## `timer_stop()`

Stop the active timer (function form of # timer_stop:).

- **Call as:** `~ timer_stop()`

**Related:** [`# timer:`](../tags/timer.md)
