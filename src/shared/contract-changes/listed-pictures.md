# Shared panels' pictures

A row of `inf:settings:listings:find`, and of `about` in `inf:settings:listings:look`, may carry `pictures`: a dark and a light picture's fingerprint and size, as the registry records them for the listed version.
`inf:settings:listings:picture` answers one of them by its item and fingerprint, or null when its bytes are not the recorded ones or cannot be read.
An older home sends no `pictures`, so a window shows each panel's name in place of one and never sends the request.
An older window ignores them.
