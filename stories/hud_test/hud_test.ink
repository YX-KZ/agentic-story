// HUD Action & Visit Count Test Story
// Tests: HUD actions, tunnels, visit counts, character-aware visits
//
// Run with: pnpm tauri dev, select this story

VAR _title = "HUD Action Test"
VAR _agentic_ink_schema = "2.0"
VAR _description = "Space combat scenario testing HUD actions and visit-count branching"
VAR _direction = "A brief space combat tutorial and scenario. Keep responses short and action-oriented."

// CHARACTER is only needed if a character file exists
// CHARACTER captain = "Sarah"

// --- GAME STATE ---
VAR torpedoes = 10
VAR shields = 100
VAR fire_result = ""
VAR scan_result = ""
VAR enemies_destroyed = 0

// --- EXTERNAL FUNCTIONS ---

// Start the story at the 'start' knot
-> start

// =============================================
// REUSABLE ACTION KNOTS (called by HUD system)
// =============================================

=== fire_action ===
{ torpedoes > 0:
    ~ torpedoes -= 1
    ~ temp hit_roll = RANDOM(1, 10)
    { hit_roll > 4:
        ~ fire_result = "hit"
        ~ enemies_destroyed += 1
        Direct hit! Torpedo count: {torpedoes}
    - else:
        ~ fire_result = "miss"
        Shot goes wide. Torpedoes: {torpedoes}
    }
- else:
    ~ fire_result = "empty"
    Click. Torpedo bay empty!
}
-> DONE

=== scan_action ===
~ temp scan_roll = RANDOM(1, 6)
{ scan_roll > 3:
    ~ scan_result = "contact"
    Scanner detects enemy vessel bearing {RANDOM(0, 359)}!
- else:
    ~ scan_result = "clear"
    All sectors clear.
}
-> DONE

=== shield_boost ===
~ temp boost = RANDOM(5, 15)
~ shields += boost
{ shields > 100:
    ~ shields = 100
}
Shields boosted to {shields}%.
-> DONE

// A 50/50 the player could spam until it lands — so its button carries a
// # hud_cooldown: (declared on the bridge). The prose is the result toast.
=== coin_flip_action ===
~ temp flip = RANDOM(0, 1)
{ flip == 1:
    Heads — the gamble pays off.
- else:
    Tails — nothing happens.
}
-> DONE

=== emergency_jump_action ===
~ hud_route("emergency_jump")
Emergency jump accepted. This action text should appear as a toast, then the story should route.
-> DONE

=== overload_reactor_action ===
~ shields -= 35
{ shields < 0:
    ~ shields = 0
}
~ hud_route("reactor_overload")
Reactor overload engaged. This action text should appear inline before the route advances.
-> DONE

// Tunnel-returning variants for the Ink-native tunnel demo below.
// HUD action knots end with -> DONE because the HUD runner jumps to them directly.
// Ink tunnel calls must instead return with ->->.

=== fire_tunnel ===
{ torpedoes > 0:
    ~ torpedoes -= 1
    ~ temp hit_roll = RANDOM(1, 10)
    { hit_roll > 4:
        ~ fire_result = "hit"
        ~ enemies_destroyed += 1
        Direct hit! Torpedo count: {torpedoes}
    - else:
        ~ fire_result = "miss"
        Shot goes wide. Torpedoes: {torpedoes}
    }
- else:
    ~ fire_result = "empty"
    Click. Torpedo bay empty!
}
->->

=== scan_tunnel ===
~ temp scan_roll = RANDOM(1, 6)
{ scan_roll > 3:
    ~ scan_result = "contact"
    Scanner detects enemy vessel bearing {RANDOM(0, 359)}!
- else:
    ~ scan_result = "clear"
    All sectors clear.
}
->->


// =============================================
// STORY
// =============================================

=== start ===
// scene: USS Venture - Briefing Room

Welcome to the USS Venture HUD Action Test.

This story tests:
- HUD buttons (Fire, Scan, Shield Boost)
- Visit-count branching (first visit vs returning)
- Use limits (3 fires per scene)
- HUD disable/enable/clear
- HUD cooldowns (Flip a Coin, Scan Area)
- Inline vs toast output modes
- HUD actions that route to a new scene with hud_route()

* [Begin mission] -> bridge

=== bridge ===
// scene: USS Venture - Bridge
# hud_action: fire, Fire Torpedoes, fire_action
# hud_action: scan, Scan Area, scan_action
# hud_action: shields, Boost Shields, shield_boost
# hud_action: jump, Emergency Jump, emergency_jump_action
# hud_action: coin, Flip a Coin, coin_flip_action
# hud_uses: fire, 3
# hud_cooldown: coin, 5
# hud_cooldown: scan, 3, Scanner recharging — [time]s

// Visit-count branching
{ bridge == 1:
    Welcome to the bridge, Captain. This is your first time here.
    Systems online. Torpedoes: {torpedoes}. Shields: {shields}%.

    Try clicking the HUD buttons on the left to fire, scan, or boost shields.
    Fire is limited to 3 uses per scene.
    Emergency Jump demonstrates a HUD action that shows a toast and routes to another scene.
    Flip a Coin is a 50/50 on a 5 second cooldown, and Scan Area has a 3 second one with its own message — press either twice in a row to see the lock.
- else:
    { bridge == 2:
        Back on the bridge. You've been here before.
        Torpedoes: {torpedoes}. Shields: {shields}%. Enemies destroyed: {enemies_destroyed}.
    - else:
        Bridge again - visit #{bridge}. You know the drill.
        Torpedoes: {torpedoes}. Shields: {shields}%.
    }
}

+ [Go to viewscreen] -> viewscreen
+ [Visit engineering] -> engineering
+ [Enter combat zone] -> combat_zone
+ {torpedoes == 0} [Reload torpedoes]
    ~ torpedoes = 10
    Torpedoes reloaded!
    -> bridge
+ [Test tunnel call] -> tunnel_test

=== viewscreen ===
// scene: Viewscreen
# hud_disable: scan, coin

// Scan and the coin flip are disabled here (one tag, two ids)
The viewscreen shows a vast nebula. Scan and Flip a Coin should be disabled.

You can still fire torpedoes and boost shields.

+ [Back to bridge] -> bridge

=== engineering ===
// scene: Engineering Bay
# hud_clear

// All HUD actions removed in engineering
Engineering bay. All HUD actions cleared here.

{ engineering == 1:
    First time in engineering. The warp core hums softly.
- else:
    Back in engineering (visit #{engineering}).
}

Shields currently at {shields}%.

+ [Repair shields]
    ~ shields = 100
    Shields restored to 100%.
    -> engineering
+ [Return to bridge] -> bridge

=== combat_zone ===
// scene: Combat Zone
# hud_output: inline
# hud_action: fire, Fire Torpedoes, fire_action
# hud_action: scan, Scan Area, scan_action
# hud_action: overload, Overload Reactor, overload_reactor_action
# hud_uses: fire, 5

// In combat zone, HUD output is INLINE (appears in story text)
Combat zone! Action results will appear inline (not as toasts).
Torpedoes: {torpedoes}. Enemies destroyed: {enemies_destroyed}.

Use the Fire and Scan buttons. Their output will appear in the text below.
Overload Reactor demonstrates inline action text followed by a routed scene change.

+ [Retreat to bridge] -> bridge
+ {enemies_destroyed >= 3} [Victory - end mission]
    -> victory

=== emergency_jump ===
// scene: Emergency Jump
# hud_clear

The ship lurches through emergency jump space.
The toast from the HUD action should remain visible during this transition.

Torpedoes: {torpedoes}. Shields: {shields}%.

+ [Stabilize and return to bridge] -> bridge

=== reactor_overload ===
// scene: Reactor Overload
# hud_clear

The reactor screams under the overload command.
The inline action text was appended before the route advanced into this scene.

Shields now read {shields}%.

+ [Vent plasma and return to bridge]
    ~ shields = 100
    Plasma vented. Shields restored to 100%.
    -> bridge

=== tunnel_test ===
// scene: Tunnel Test
# hud_clear

This tests the inline tunnel pattern (Ink-native, no HUD).

+ [Fire using tunnel syntax]
    -> fire_tunnel ->
    { fire_result == "hit":
        The tunnel-called fire was a HIT!
    - else:
        { fire_result == "miss":
            The tunnel-called fire MISSED.
        - else:
            Torpedo bay empty from tunnel call.
        }
    }
    -> tunnel_test
+ [Scan using tunnel syntax]
    -> scan_tunnel ->
    { scan_result == "contact":
        Tunnel scan found a contact!
    - else:
        Tunnel scan came back clear.
    }
    -> tunnel_test
+ [Back to bridge] -> bridge


// =============================================
// COMPLEX VISIT-COUNT LOGIC
// =============================================

=== victory ===
// scene: Victory
# hud_clear

// AND/OR logic for visit-count conditions
{ bridge > 0 and engineering > 0:
    You visited both the bridge and engineering during this mission.
- else:
    { not (bridge > 0): You never visited the bridge! }
    { not (engineering > 0): You skipped engineering entirely. }
}

Mission complete!
Enemies destroyed: {enemies_destroyed}
Torpedoes remaining: {torpedoes}
Final shields: {shields}%

Bridge visits: {bridge}
Engineering visits: {engineering}
Viewscreen visits: {viewscreen}

* [Play again] -> start
* [End] -> END
