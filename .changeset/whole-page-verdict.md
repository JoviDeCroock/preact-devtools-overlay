---
"preact-devtools-overlay": patch
---

`interact` and `after_edit` end with a whole-page line ("Whole page: no other current problems.", or the current problems from before the action), so no `get_problems` call is needed after them. `interact` also says which lists grew or shrank ("ul.notes: 3 → 2 items").
