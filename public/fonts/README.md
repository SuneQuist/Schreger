# Optional Schreger branding fonts

Copy your original `JacquardaBastarda9-Regular.ttf` and
`Yarndings20Charted-Regular.ttf` into this directory. The supplied source
archive does not contain font binaries. Both fonts identify themselves as
SIL Open Font License 1.1 in their metadata. Retain the accompanying copyright
and license notices when distributing them.

Roboto is supplied through the Fontsource npm dependency and bundled locally
by Vite. No Google Fonts CDN or external font request is required.

Without the decorative fonts, the logo falls back to Georgia and instrument
symbols fall back to colored dots. The optional font assets are automatically
included in the existing offline build when present.
