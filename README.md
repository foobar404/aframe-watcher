## aframe-watcher

Companion server to the A-Frame Inspector to sync changes back to HTML files.

Are you tired of switching back and forth between your text editor, the Inspector, and refreshing? Now you can save your changes from the Inspector directly to your HTML files. The Inspector has built-in support with a save button for the Watcher. Just make sure your entities have defined IDs.

### Usage

Install via npm:

```
npm install -g aframe-watcher
```

Then launch aframe-watcher in your project directory containing HTML files.

```
aframe-watcher
```

You can also specify which HTML files to watch using glob patterns.

```
aframe-watcher foo.html templates/*.html
```

Open the Inspector on an A-Frame scene with `ctrl + alt + i`:

```html
<a-scene inspector="url: https://cdn.jsdelivr.net/gh/aframevr/aframe-inspector@master/dist/aframe-inspector.min.js">
```

Make changes and hit save:

![](https://user-images.githubusercontent.com/674727/49696477-fa525f00-fb5e-11e8-92e9-be0c9461f4ac.png)

Then accept the changes from the command line:

![](https://user-images.githubusercontent.com/674727/49696426-80ba7100-fb5e-11e8-93b5-6f79cafa6b5a.png)

The watcher will then modify your HTML files in place.

### CLI Flags

| Flag | Description |
|------|-------------|
| `--auto-save` | Skip the confirmation prompt and apply all changes automatically. |
| `--exclude <pattern>` | Exclude a file, folder, or glob pattern from being modified. Can be used multiple times. |

```
aframe-watcher --auto-save
aframe-watcher --exclude node_modules --exclude dist
aframe-watcher foo.html --auto-save --exclude vendor
```

### Features

#### Component Updates

Updates component values on entities by ID via the `/save` endpoint. Supports both single-property components (e.g., `position`, `rotation`, `scale`) and multi-property components (e.g., `material`, `geometry`).

Entities must have a defined `id`:

```html
<a-entity id="myBox" position="0 1 0" material="color: red"></a-entity>
```

#### Structural Actions

The `/actions` endpoint supports the following structural operations:

| Action | Description |
|--------|-------------|
| `entitycreate` | Creates a new entity inside a parent (or `<a-scene>` by default), at an optional child index. |
| `entitydelete` | Removes an entity by ID from the HTML file. |
| `entityreparent` | Moves an entity under a new parent, at an optional child index. |
| `componentadd` | Adds a component/attribute to an entity by ID. |
| `componentremove` | Removes a component/attribute from an entity by ID. |
| `assetset` | Adds or updates an asset inside `<a-assets>` (creates `<a-assets>` if missing). |
| `assetremove` | Removes an asset from `<a-assets>` by ID or src. |
| `assetsync` | Replaces all children of `<a-assets>` with a provided list of assets. |
