# FluxAtlas logo

Isaac chose these on January 1, 2027. They are vector files, so they stay sharp at any size.

| File | For |
|---|---|
| `fa-icon-square.svg` | App icon, and pictures of us on other sites, which round or crop the corners themselves |
| `fa-icon-rounded.svg` | The icon on a page, or in a browser tab |
| `fa-logo-colour.svg` | The logo on white or another light ground |
| `fa-logo-colour-on-dark.svg` | The logo on a dark ground. Same shapes, in the colours of the icon |
| `fa-logo-one-colour.svg` | Print, stamps and watermarks |

`link-preview.png` is the picture shown when someone shares a link to the site. `node scripts/make_icons.mjs`, run in
`web/`, draws it and the map app's icons in `web/icons` from these files.

The website pages use `fa-icon-rounded.svg` in the browser tab, `fa-logo-colour.svg` in the top left corner and
the footer, `fa-logo-colour-on-dark.svg` in that corner over the globe, and `fa-logo-one-colour.svg` on the printed field card. The build copies this folder to `/app/welcome/brand`, so everything in
it is public once the site is published.
