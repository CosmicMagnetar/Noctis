# 3D office art

All models here are CC0 (public domain). Thank you to their makers.

| Folder | Pack | Author | Licence |
|---|---|---|---|
| `models/` | KayKit Character Pack: Adventurers 1.0 ([GitHub](https://github.com/KayKit-Game-Assets/KayKit-Character-Pack-Adventures-1.0)) | Kay Lousberg, www.kaylousberg.com | CC0 1.0 |
| `furniture/*.gltf`, `furniture/*.bin`, `furniture/furniturebits_texture.png` | KayKit Furniture Bits 1.0 ([GitHub](https://github.com/KayKit-Game-Assets/KayKit-Furniture-Bits-1.0)) | Kay Lousberg | CC0 1.0 |
| `furniture/*.obj`, `furniture/*.mtl` | Furniture Pack 1.0 ([kenney.nl](https://kenney.nl/assets/furniture-kit), via [OpenGameArt](https://opengameart.org/content/furniture-kit)) | Kenney, www.kenney.nl | CC0 1.0 |

`models/rig.glb` is the Rogue character, with 14 of its animations kept. The other four characters
(`knight`, `mage`, `barbarian`, `rogue_hooded`) have no animations: they lend their parts (heads,
hats, bodies, capes, props) to the shared rig. Both were made with `assets/gen/prune-glb.mjs`:

```sh
node assets/gen/prune-glb.mjs Rogue.glb ui/office3d/models/rig.glb Idle,Walking_A,Running_A,Sit_Chair_Down,Sit_Chair_Idle,Sit_Chair_StandUp,Interact,Use_Item,Cheer,Hit_B,Sit_Floor_Idle,Spellcasting,PickUp,Jump_Full_Short
node assets/gen/prune-glb.mjs Knight.glb ui/office3d/models/knight.glb -
```

three.js (`ui/vendor/three/`, MIT) is copied from `node_modules` by `npm run vendor:three`.
