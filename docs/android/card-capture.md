# A card's camera and microphone

An open card's code may use the camera and microphone with a website's own calls once the captain presses Allow in the row above it,
as on the iPhone (`docs/live-prototype-security.md`,
"Camera and microphone").

- `CardCapture` is one body's capture and `PhoneCaptures` every body's: which one is on, whether the app is on screen, and a call's claim on the microphone.
- `CardCaptureRow` draws above the body and `CardCaptureChip` under the top bar while the row is out of sight, on every tab.
- `PhoneCapturesInWorkspace` asks for the camera and microphone permissions and hears the window start and stop; the system's question only pauses the window, so it ends nothing.
- `CardChrome` answers WebView's permission ask through `CardCapture.grants`, draws nothing in a video with no picture yet, where WebView draws a gray play mark, and shows no dialog a page asks for.
- While a card asks or captures, and until what covers it goes,
  `CardCapture.look` reads four times a second whether a sheet or full screen covers it,
  since a dialog's window tells the card under it nothing,
  and whether a phone call rings or runs.
  Android tells an app without the phone permission of a call by the phone's sound mode alone,
  and a ring on vibrate or silent leaves that mode as it was:
  such a ring ends nothing until the call is answered, and the answer ends the capture.
- `PressWebView` counts a press from its input connection too, since the on-screen keyboard sends words there and no key.
  `CardBody` counts one from the text menu it opens, since Paste and Cut write into the page from there.
  An option picked from a page's own list counts for nothing here, since WebView draws that list in a window of its own and tells the app nothing of the pick:
  the card's page holds the answer back and it is kept with the person's next press in the body, where an iPhone keeps it at once.
- `CardCapture.soundMayStart` lifts the WebView's press rule while a capturing card's sound starts, and puts it back once the page says it has,
  so a muted preview made before the capture still plays.
- The WebView draws only while it shows, so a card turned to its thread keeps its devices and pauses what it draws.
