# The proxy a background program was started with

`carried-proxy.json`,
in the data folder and in the work folder,
holds the proxy variables the program its service manager starts there uses (`docs/helper/carried-proxy.md`).
It can hold a proxy's password, so only its owner reads it.
A missing file means none, and one that cannot be read is said without its content and replaced at the next start.
An older build neither reads nor changes it.
It stays on its computer: a move of the first mate to another computer does not carry it.
