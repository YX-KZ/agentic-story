<!-- keywords: pause-beat-default-exchanges, checker diagnostic, lint rule -->

# `pause-beat-default-exchanges`

A beat followed by `...` has no # max_exchanges: — it is a 3-exchange conversation.

Without `# max_exchanges:` a beat is a conversation with the default of 3 replies, and a `...` after a conversation waits until the player has talked or pressed Continue. For one line and a tap, add `# max_exchanges: 0` to the beat. For a conversation, write the count you mean so the scene reads the way it plays.
