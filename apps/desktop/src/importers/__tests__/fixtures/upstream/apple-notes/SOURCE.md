# Apple Notes public protobuf corpus

Unchanged exported note-body test blobs from `threeplanetssoftware/apple_cloud_notes_parser`, commit `4754a2b62686570cca46690d101079e80cf6ae66`, `spec/data/exported_blobs/`, under the adjacent MIT license. Server-record/share-data blobs and password examples are not included.

The upstream data README states that actual NoteStore databases and device backup folders are non-distributable symlink targets, not checked-in fixtures. These note-body blobs can validate protobuf and formatting behavior; they cannot establish that a constructed SQLite store matches every live Apple schema. Any generated store must be identified separately.

| File | Bytes | SHA-256 |
| --- | ---: | --- |
| `block_quotes_gzipped.bin` | 343 | `9a130895296d50e73e98b3d6196c502c81fe97fbaa33e3545455bdef2547c74d` |
| `color_formatting_gzipped.bin` | 1308 | `30ed85e8dc46c6d0b5cef72f127a667d50a61e719373fecbc9ffd265bdd46b90` |
| `emoji_formatting_1_gzipped.bin` | 673 | `84b5d9a906782f3d6ae4ddd27013c083d611e497cb79d0d2a686dba6b6604793` |
| `emoji_formatting_2_gzipped.bin` | 799 | `751e6db27de1d28813ec4e2fb7a346350ec7278793426678a5f38f975beecfd2` |
| `emoji_formatting_3_gzipped.bin` | 698 | `b6e2f04481171d62f2d2fbc9f8e2b13db7392a4b8a073ae5b2255d9462810c83` |
| `list_indents_gzipped.bin` | 629 | `a286478f9fbf0b2fbb22c53f8d43c1799996bf22c7bedc75bb9df4e27f2bdec4` |
| `simple_note_protobuf.bin` | 117 | `7e833b26fa576eae25977a904f2a9133b66f0e941c783dba9731142a48705bd6` |
| `simple_note_protobuf_gzipped.bin` | 109 | `7b5cb9ea2b557edaa3c51162ef3a51d94f1da351f0d6a70a9a27ef10d5f4f21a` |
| `table_formats_gzipped.bin` | 1218 | `280d099cf9e68253e7a13f300241e269f3420eda463314cb9f3b57437a71158b` |
| `table_gzipped.bin` | 1101 | `37a4b9b8575f56c24a0255b8c39b2247df01e5449169727fef92e715d7d945e3` |
| `text_decorations_gzipped.bin` | 360 | `309ba5bac637e995e4745ebd693bc33ddb747c51b33d7dea443716f246830851` |
| `url_gzipped.bin` | 509 | `80252815edbb385c4124851960cc62956c440e8563f30c2121c0201838317b78` |
| `wide_characters_gzipped.bin` | 468 | `c1961a2567dd6c9a53e2bcff4837acb4e804e056111662a796ad0bf374cc0a2a` |
| `html_gzipped.bin` | 720 | `b06c0250f6ebf97e555a7b65e25b993bf376ed9547631f362c57299d43521027` |
| `right_to_left_table_gzipped.bin` | 935 | `9d6fb1df79ed97aab12e72be66457e2bd76ef2839ee1e3b39fa0f0efaa645954` |
