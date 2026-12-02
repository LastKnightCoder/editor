# Apple Notes protobuf schema

`descriptor.ts` is copied from `obsidianmd/obsidian-importer` commit `fa9444a188459f227b07ec121ad03d26bd6b301a`, `src/formats/apple-notes/descriptor.ts`. Its embedded MIT notice attributes the schema to Three Planets Software. The corresponding license is preserved here.

Public note-body samples from `threeplanetssoftware/apple_cloud_notes_parser` are identified separately in the importer fixture directory. This schema does not imply support for every live Apple database schema.

The table merge-data traversal in `../table.ts` adapts the algorithm in `obsidianmd/obsidian-importer`, `src/formats/apple-notes/convert-table.ts`, at the same fixed commit. Its MIT license is preserved as `OBSIDIAN-LICENSE`.
