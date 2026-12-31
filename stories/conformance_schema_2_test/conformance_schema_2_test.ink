// Conformance fixture (schema 2.0, Agentic Ink 2.0) — additive to the frozen
// suites. Locks acceptance of the first public header: a story declaring
// `VAR _agentic_ink_schema = "2.0"` loads as Supported (Rust loader, see
// `schema_2_fixture_and_1x_fixtures_load_as_supported` in
// src-tauri/src/modules/story.rs) and compiles, walks and reads its metadata
// in the engine (src/lib/conformance/schema2.test.ts). The other conformance
// fixtures keep their 1.x headers: together they lock that the 1.x labels
// (the 2.0 beta) keep loading.
//
// Every future release keeps this story AND both tests green UNMODIFIED.
// Extend coverage by adding new fixtures, never by editing this one.

VAR _title = "Conformance: Schema 2.0"
VAR _agentic_ink_schema = "2.0"

-> opening

=== opening ===
A story written for Agentic Ink 2.0 opens.
-> ending

=== ending ===
Done.
-> END
