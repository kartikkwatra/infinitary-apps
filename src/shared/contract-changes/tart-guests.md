# Virtual machines on a Mac

- A project's `runsIn` and a task's may also be `tart-linux` or `tart-macos`: Tart holds a Linux or a macOS virtual machine for each task.
- `inf:repos:configure` takes both; an older home refuses them, as it does any name it does not know.
- `inf:session:open`, `inf:working-copy:prepare` and `inf:working-copy:move-in` carry them only to a computer with this change, and the home says that any other must be updated.
- `inf:computers:container-apps` and the order `inf:computer:container-apps` take an optional last argument, `{ "guests": true }`, which adds how Tart is there for each.
  Without it the answer names the three container apps alone, since an asker from before this change reads no other name.
- The home sends the order that argument only to a computer with this change, and marks no virtual machine for one without it.
- The required programs of a placement reading may name `container-runtime.tart-linux` or `container-runtime.tart-macos`; an older computer finds no program of that name, and answers so.
- The `environment` in the facts of an `inf:work:secret-use` check or inject, and of a bring's keys, may carry the optional `guest`, `true` for a virtual machine, and the home's card then calls it one.
  A home from before this change refuses the field, and never meets it, since it places no task in a virtual machine.
