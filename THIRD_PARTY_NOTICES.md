# ASCII rendering credits

Typescape adapts two small open-source rendering techniques. It retains its own standalone Canvas/WebGL2 renderer; no upstream app, package runtime, WebAssembly binary, model weights or remote assets are bundled by these adaptations. The abstract-field shaders and Canvas fallback are original implementations.

| Project | Pinned revision | Adaptation |
| --- | --- | --- |
| [ju3adotdev/asciify](https://github.com/ju3adotdev/asciify) | `067df8a5907ee4a941e10abd3596d2872943c5ba` | Sobel luminance convolution from `engine.js`. Directional glyph mapping follows the contour tangent; the upstream gradient-to-line mapping was corrected. |
| [artalis-io/glif](https://github.com/artalis-io/glif) | `465ef077e0b34759c8c48f43ae30c422a7096aa2` | Glyph-match hysteresis from `src/temporal.c`: retain the previous glyph unless a replacement sufficiently improves shape error. The full C/WASM pipeline and hash cache are not included. |

Both projects use MIT licenses. Their complete copyright and permission notices are in [asciify-MIT.txt](dist/licenses/asciify-MIT.txt) and [glif-MIT.txt](dist/licenses/glif-MIT.txt). [THIRD_PARTY.txt](dist/licenses/THIRD_PARTY.txt) combines both notices with exact source URLs and adaptation details for portable exports.

## Evaluated, not incorporated

- [dwooods/asciify](https://github.com/dwooods/asciify), revision `fea7bbe708e819bc879c422e18d27d8f4706e18d`: reviewed the normalized glyph-shape/ink-coverage matching in `dither.js`. Its code is not included. Its MIT license also retains a separate Lachlan Arthur MIT notice for inherited dithering and braille routines.
- [sister-software/asciify](https://github.com/sister-software/asciify), revision `d419a5d6de027d521b34833759faf31c3aafcb6a`: reviewed the WebGL glyph atlas, one-pass rasterization and Canvas fallback. This package is not included; its MIT license was verified from the source.

See [the artwork notes](ARTWORK.md) for the bundled media and its sources. Native and development dependencies keep their own licenses.

## GIF export

Typescape bundles the [gifenc](https://github.com/mattdesl/gifenc) 1.0.3 ECMAScript module from the npm package for local GIF encoding. The bundle omits the source map comment. Its license is distributed as [gifenc-MIT.txt](dist/licenses/gifenc-MIT.txt).

## Cypress Court photographic references

Eadweard Muybridge, *Animal Locomotion*, plate 716 (1887), detail. William A. Clark Fund, National Gallery of Art. Public domain.
https://www.nga.gov/artworks/220470-plate-number-716-cat-walking-change-galloping

Rosana Prada, *Mine, this snow is all mine!!* (2007). Rear-view photograph cropped for the reference sheet. Creative Commons Attribution 2.0 Generic.
https://commons.wikimedia.org/wiki/File:Cat_walking_on_the_snow-Zanastardust.jpg
https://creativecommons.org/licenses/by/2.0/
