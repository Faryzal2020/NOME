# Scenery Object Definitions & Shape System

This directory contains JSON configuration files defining scenery and building objects for the Mission Editor and 3D Scenery Viewer. Any `.json` file placed in this folder is automatically discovered, merged, and registered across the editor UI, Circle Generator, Extender snapping tools, and 3D previewer.

---

## 1. Core Design Philosophy

### Authored Bounding Box vs. 3D Rendering Geometry
- **Authored Bounding Box (`x`, `z`, `y`)**: Represents the single parent axis-aligned bounding box (AABB) in meters. This bounding box is used by physics, placement tools, grid snapping, Extender offset calculations, and minimap icons.
- **3D Rendering Geometry (`parts[]`)**: Used exclusively inside the 3D Viewer for visual representation and ghost placement previews. **Sub-parts are NOT saved into mission files as separate entities**—the mission file retains a single entity entry referencing the object type name (e.g., `"Factory_tall"`).

---

## 2. Object Schema Reference

### Top-Level Fields

| Field | Type | Description |
| :--- | :--- | :--- |
| `category` | `string` | Optional for overriding the object's category. Acceptable values: aircraft, vehicles, ships, buildings, scenery |
| `x` | `number` | Authored total width (East-West span in meters). |
| `z` | `number` | Authored total depth (North-South span in meters). |
| `y` | `number` | Authored total height (Vertical span in meters). |
| `shape` | `string` | `"compound"` for multi-part shapes, or primitive name (`"box"`, `"cylinder"`, `"cone"`, etc.). |
| `color` | `string` / `number` | Primary hex color (e.g. `"#c9c9c9"` or `0xc9c9c9`). |
| `parts` | `array` | Array of sub-part definitions (required when `shape: "compound"`). |

---

## 3. Supported Shape Primitives

Each sub-part in `parts[]` (or a single-part object) can specify any of the following primitive shapes:

| Shape | Parameters | Description |
| :--- | :--- | :--- |
| **`box`** | `size: [x, y, z]` | Standard rectangular cuboid. |
| **`cylinder`** | `size: [w, h, d]`, `radiusTop`, `radiusBottom` | Cylindrical pillar or disk. |
| **`cone`** | `size: [w, h, d]`, `radius` | Tapered cone (roof spires, funnels). |
| **`sphere`** | `size: [x, y, z]`, `radius` | Spherical dome or storage tank. |
| **`torus`** | `radius`, `tubeRadius` (or `thickness`) | Ring/donut geometry (decorative trim, piping rings). |
| **`tube`** | `size: [w, h, d]`, `thickness`, `innerRadius` | Hollow cylinder (smokestacks, pipes, ring walls). |
| **`wedge`** / **`ramp`** | `size: [x, y, z]` | Right-triangle prism sliced diagonally for roof slopes or ramps. |
| **`prism`** | `sides: N`, `size: [w, h, d]`, `radius` | Regular N-sided polygon extrusion (`sides: 3` = triangular, `sides: 6` = hexagonal). |
| **`extrude`** | `profile: [[px, py], ...]`, `size: [x, y, z]` | Custom 2D profile extruded along depth $Z$. Normalized coordinates range from `-0.5` to `+0.5`. |

### Sub-Part Transformation & Styling

| Property | Type | Description |
| :--- | :--- | :--- |
| `offset` | `[dx, dy, dz]` | Local position offset relative to parent origin $(0, 0, 0)$. |
| `rotation` | `[pitch, yaw, roll]` | Local rotation in degrees. |
| `color` | `string` | Part-specific hex color override. |
| `opacity` | `number` | Part-specific opacity (`0.0` to `1.0`). |

---

## 4. Complex Shape Examples

### Example 1: Industrial Building with Off-Center Annex (`Factory_tall`)
A main 70m tall tower with a low side annex and an integrated hollow smokestack:

```json
{
  "Factory_tall": {
    "x": 40,
    "z": 40,
    "y": 70,
    "shape": "compound",
    "color": "#c9c9c9",
    "parts": [
      {
        "shape": "box",
        "size": [40, 70, 40],
        "offset": [0, 0, 0]
      },
      {
        "shape": "box",
        "size": [55, 12, 25],
        "offset": [20, -29, 0],
        "color": "#a0a0a0"
      },
      {
        "shape": "tube",
        "size": [8, 80, 8],
        "thickness": 1.2,
        "offset": [-15, 5, -15],
        "color": "#707070"
      }
    ]
  }
}
```

---

### Example 2: House with Gabled Roof (`House`)
Combines a rectangular lower wall section with a 3-sided triangular prism roof:

```json
{
  "House": {
    "x": 20,
    "z": 30,
    "y": 15,
    "shape": "compound",
    "color": "#bdc3c7",
    "parts": [
      {
        "shape": "box",
        "size": [20, 9, 30],
        "offset": [0, -3, 0],
        "color": "#e0e0e0"
      },
      {
        "shape": "prism",
        "sides": 3,
        "size": [22, 6, 32],
        "offset": [0, 4.5, 0],
        "color": "#aa4433"
      }
    ]
  }
}
```

---

### Example 3: Airport Control Tower (`ControlTower`)
A hexagonal base shaft with an inverted tapered glass control cabin and a conical radar roof:

```json
{
  "ControlTower": {
    "x": 15,
    "z": 15,
    "y": 45,
    "shape": "compound",
    "color": "#4a6572",
    "parts": [
      {
        "shape": "prism",
        "sides": 6,
        "size": [12, 35, 12],
        "offset": [0, -5, 0],
        "color": "#34495e"
      },
      {
        "shape": "cylinder",
        "radiusTop": 8,
        "radiusBottom": 5,
        "size": [16, 10, 16],
        "offset": [0, 17.5, 0],
        "color": "#2c3e50"
      },
      {
        "shape": "cone",
        "size": [14, 5, 14],
        "offset": [0, 22.5, 0],
        "color": "#e74c3c"
      }
    ]
  }
}
```

---

### Example 4: Industrial Smokestack with Warning Ring (`Smokestack`)
A hollow cylindrical pipe with a red torus warning ring near the rim:

```json
{
  "Smokestack": {
    "x": 12,
    "z": 12,
    "y": 60,
    "shape": "compound",
    "color": "#7f8c8d",
    "parts": [
      {
        "shape": "tube",
        "size": [10, 60, 10],
        "thickness": 1.5,
        "offset": [0, 0, 0],
        "color": "#95a5a6"
      },
      {
        "shape": "torus",
        "radius": 5.5,
        "tubeRadius": 0.8,
        "offset": [0, 28, 0],
        "color": "#c0392b"
      }
    ]
  }
}
```
