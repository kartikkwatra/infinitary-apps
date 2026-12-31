A Secrets run that the system's loader ended for a library it could not load says so (docs/secrets.md, "Why a run failed").
`inf:work:secret-use`'s `ended` result for a signal may carry the new optional `libraryNotLoaded: true`, and a receipt the home answers may carry the same.
Each is sent only to a side that lists this change, because an older side's strict schema refuses an unknown field.
Without the change, the run reports its signal reason alone.
