<!-- keywords: bad-divert, checker diagnostic, lint rule -->

# `bad-divert`

Value must be a divert of the form `-> knot_name`.

This tag routes somewhere, so its value must be `-> knot_name` (a real knot or knot.stitch). Also: never put `->` inside a STRING argument to a function — pass the bare stitch name instead.
