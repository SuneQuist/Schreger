# Local SoundFonts

Keep your existing `GeneralUser-GS.sf2` file here as `generaluser.sf2`.
Official default bank: https://github.com/mrbumpy409/GeneralUser-GS

Optional: copy the supplied exact MuseScore General v0.2 SF3 to
`musescore-general.sf3` (39,900,972 bytes, SHA-256
`5b85b6c2c61d10b2b91cddd41efcce7b25cd31c8271d511c73afafbef20b6fa3`).
Use Add library under SoundFont libraries; the optional bank is downloaded
from this installation only on explicit request and persisted in IndexedDB.
Or import your own SF2/SF3 directly, without copying files into public.
The optional bank is excluded from mandatory offline precaching.

Retain the corresponding license and sample credits under `public/licenses/`.
The source ZIP excludes sample libraries. The separate optional asset ZIP
contains the supplied compressed bank and its notices. SF2 is a fallback if
compressed playback is problematic, subject to file-size and memory limits.
