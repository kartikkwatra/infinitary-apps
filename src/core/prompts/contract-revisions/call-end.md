# The first mate ends a voice call when asked

An outside report found that a call left on at a computer nobody is at could be neither seen nor ended from anywhere else, while its microphone stayed open.
Every window and phone now shows such a call and ends it, and the first mate ends it too when the captain asks.
`app_change` gains the asked action `call-end` in the `general` area, over `inf:call:end`, with no value.
Its current value, read through `app_state`, says whether a call is on and names the device it is on, so the first mate can answer where a call is on as well.
It ends the call on whichever device holds it, a call in the first mate's own window included, waits behind no other change, and leaves one feed line naming the device.
