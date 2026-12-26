# A heavy run may be declared able to leave

The approved plan for sending any declared heavy run to GitHub: whoever starts a run says whether it needs only the project's files and what to bring back, and nothing leaves without that.
The one served home is `CREWMATE_LOAD_LINE` in `src/core/pi/piResources.ts`, included only when the task's computer supports the load command.
A crewmate is now told when to add `--can-leave --bring <path|none>`.
This adds about 75 tokens by the app's characters-per-four estimate on a load-enabled crewmate; the first mate's fixed prompt is unchanged.
