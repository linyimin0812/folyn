# Single selection in the pet launcher

The compact launcher showed a keyboard selection on the first recent tile and a second hover background on another tile. Use the existing grid cursor to drive one highlight across recent and pinned tools. Pointer movement should change the selected tile without stealing focus from the search field. Arrow keys should take over with the pointer stationary. Enter from search opens the selected tool. Preserve independent pin actions, keyboard focus indicators and the initial most recent selection. Cover the transition with a focused regression test.

## Verification

The new regression failed before the fix because the cursor stayed on the database tile after moving to Mira. All 155 tests in five related suites passed after the fix. An isolated WebKit render of the compact body and tiles with the project stylesheet showed exactly one filled tile at startup, after moving to Mira, after changing the selection with the pointer stationary, and after moving to the pinned copy. Native host behavior is mocked.
