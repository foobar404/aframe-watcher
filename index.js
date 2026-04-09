#!/usr/bin/env node
const bodyParser = require('body-parser');
const Confirm = require('prompt-confirm');
const cors = require('cors');
const crypto = require('crypto');
const express = require('express');
const fs = require('fs');
const glob = require('glob');
const path = require('path');

let files;
let autoSave = false;
let excludes = [];

// Parse command line arguments
let i = 0;
while (i < process.argv.length) {
  const arg = process.argv[i];
  if (arg === '--auto-save') {
    autoSave = true;
    process.argv.splice(i, 1);
  } else if (arg === '--exclude') {
    const nextIndex = i + 1;
    if (nextIndex < process.argv.length) {
      let pattern = process.argv[nextIndex];
      if (!pattern.includes('*')) {
        if (pattern.includes('.')) {
          pattern = '**/' + pattern;
        } else {
          pattern = '**/' + pattern + '/**';
        }
      }
      excludes.push(pattern);
      process.argv.splice(i, 2);
    } else {
      i++;
    }
  } else {
    i++;
  }
}

const app = express()
app.use(cors());
app.use(bodyParser.urlencoded({extended: true}));
app.use(bodyParser.json());

const ACTION_TYPES = {
  ENTITY_CREATE: 'entitycreate',
  ENTITY_DELETE: 'entitydelete',
  ENTITY_REPARENT: 'entityreparent',
  COMPONENT_ADD: 'componentadd',
  COMPONENT_REMOVE: 'componentremove',
  ASSET_SET: 'assetset',
  ASSET_REMOVE: 'assetremove',
  ASSET_SYNC: 'assetsync'
};

const VOID_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr'
]);

app.post('/save', (req, res) => {
  const changes = req.body;

  if (autoSave) {
    sync(changes);
    res.sendStatus(200);
    return;
  }

  // Prompt to confirm.
  console.log([
    `\nA-Frame Inspector from ${req.hostname} has requested the following changes:\n`,
    `${prettyPrintChanges(changes)}`,
    'Do you allow the A-Frame Inspector Watcher to write these updates directly ' +
    'within this directory?'
  ].join('\n'));

  const prompt = new Confirm('Y/n');
  prompt.run().then(answer => {
    // Denied.
    if (!answer) { res.sendStatus(403); }

    // Accepted.
    sync(changes);
    res.sendStatus(200);
  });
});

app.post('/actions', (req, res) => {
  const actions = Array.isArray(req.body && req.body.actions) ? req.body.actions : [];

  if (autoSave) {
    syncActions(actions);
    res.sendStatus(200);
    return;
  }

  console.log([
    `\nA-Frame Inspector from ${req.hostname} has requested structural/component actions:\n`,
    `${prettyPrintActions(actions)}`,
    'Do you allow the A-Frame Inspector Watcher to write these updates directly ' +
    'within this directory?'
  ].join('\n'));

  const prompt = new Confirm('Y/n');
  prompt.run().then(answer => {
    if (!answer) {
      res.sendStatus(403);
      return;
    }

    syncActions(actions);
    res.sendStatus(200);
  });
});

function prettyPrintChanges (changes) {
  let output = '';
  Object.keys(changes).forEach(id => {
    output += `#${id}:\n`;
    Object.keys(changes[id]).forEach(component => {
      if (typeof changes[id][component] === 'object') {
        output += `  ${component}:\n`;
        Object.keys(changes[id][component]).forEach(property => {
          output += `    ${property}: ${changes[id][component][property]}\n`;
        });
      } else {
        output += `  ${component}: ${JSON.stringify(changes[id][component])}\n`;
      }
    });
    output += '\n';
  });
  return output;
}

function prettyPrintActions (actions) {
  if (!actions.length) {
    return '(no actions)';
  }

  return actions.map((action, index) => {
    const type = action && action.type ? action.type : 'unknown';
    const payload = action && action.payload ? action.payload : {};
    return `${index + 1}. ${type}: ${JSON.stringify(payload)}`;
  }).join('\n');
}

function sync (changes) {
  files.forEach(file => {
    const contents = updateFile(file, fs.readFileSync(file, 'utf-8'), changes);
    fs.writeFileSync(file, contents);
  });
  console.log('Sync complete.');
}

function syncActions (actions) {
  if (!actions.length) {
    console.log('No actions to sync.');
    return;
  }

  files.forEach(file => {
    const contents = updateFileWithActions(file, fs.readFileSync(file, 'utf-8'), actions);
    fs.writeFileSync(file, contents);
  });
  console.log('Action sync complete.');
}

/**
 * Given changes, scan for IDs, and write to HTML file.
 */
function updateFile (file, content, changes) {
  // Matches any character including line breaks.
  const element = '(<a-[\\w]+)';
  const filler = '([^]*?)';
  const whitespace = '[\\s\\n]';
  const propertyDelimit = '["\\s;\]';

  Object.keys(changes).forEach(id => {
    // Scan for ID in file.
    const regex = new RegExp(`${element}${filler}(${whitespace})id="${id}"${filler}>`);
    const match = regex.exec(content);
    if (!match) { return; }

    // Might match unwanted parent entities, filter out.
    const entitySplit = match[0].split('<a-');
    let entityString = '<a-' + entitySplit[entitySplit.length - 1];
    const originalEntityString = entityString;

    // Post-process regex to get only last occurence.
    const idWhitespaceMatch = match[3];

    // Scan for components within entity.
    Object.keys(changes[id]).forEach(attribute => {
      // Check if component is defined already.
      const attributeRegex = new RegExp(`(${whitespace})${attribute}="(.*?)(;?)"`);
      const attributeMatch = attributeRegex.exec(entityString);
      const value = changes[id][attribute];

      if (typeof value === 'string') {
        // Single-property attribute match (e.g., position, rotation, scale).
        if (attributeMatch) {
          const whitespaceMatch = attributeMatch[1];
          // Modify.
          entityString = entityString.replace(
            new RegExp(`${whitespaceMatch}${attribute}=".*?"`),
            `${whitespaceMatch}${attribute}="${value}"`
          );
        } else {
          // Add.
          entityString = entityString.replace(
            new RegExp(`${idWhitespaceMatch}id="${id}"`),
            `${idWhitespaceMatch}id="${id}" ${attribute}="${value}"`
          );
        }
      } else {
        // Multi-property attribute match (e.g., material).
        Object.keys(value).forEach(property => {
          const attributeMatch = attributeRegex.exec(entityString);
          const propertyValue = value[property];

          if (attributeMatch) {
            // Modify attribute.
            let attributeString = attributeMatch[0];
            const whitespaceMatch = attributeMatch[1];
            const propertyRegex = new RegExp(`(${propertyDelimit})${property}:(.*?)([";])`);
            propertyMatch = propertyRegex.exec(attributeMatch);

            if (propertyMatch) {
              // Modify property.
              const propertyDelimitMatch = propertyMatch[1];
              attributeString = attributeString.replace(
                new RegExp(`${propertyDelimitMatch}${property}:(.*?)([";])`),
                `${propertyDelimitMatch}${property}: ${propertyValue}${propertyMatch[3]}`
              );
            } else {
              // Add property to existing.
              attributeString = attributeString.replace(
                new RegExp(`${whitespaceMatch}${attribute}="(.*?)(;?)"`),
                `${whitespaceMatch}${attribute}="${attributeMatch[2]}${attributeMatch[3]}; ${property}: ${propertyValue}"`
              );
            }

            // Update entity string with updated component.
            entityString = entityString.replace(attributeMatch[0], attributeString);
          } else {
            // Add component entirely.
            entityString = entityString.replace(
              new RegExp(`${idWhitespaceMatch}id="${id}"`),
              `${idWhitespaceMatch}id="${id}" ${attribute}="${property}: ${propertyValue}"`
            );
          }
        });
      }

      console.log(`Updated ${attribute} of #${id} in ${file}.`);
    });

    // Splice in updated entity string into file content.
    content = content.replace(originalEntityString, entityString);
  });

  return content;
}
module.exports.updateFile = updateFile;

function updateFileWithActions (file, content, actions) {
  let nextContent = content;

  actions.forEach(action => {
    nextContent = applyAction(file, nextContent, action);
  });

  return nextContent;
}
module.exports.updateFileWithActions = updateFileWithActions;

function applyAction (file, content, action) {
  if (!action || !action.type) {
    return content;
  }

  const type = String(action.type).toLowerCase();
  const payload = action.payload || {};

  if (type === ACTION_TYPES.ENTITY_CREATE) {
    return applyEntityCreate(file, content, payload);
  }

  if (type === ACTION_TYPES.ENTITY_DELETE) {
    return applyEntityDelete(file, content, payload);
  }

  if (type === ACTION_TYPES.ENTITY_REPARENT) {
    return applyEntityReparent(file, content, payload);
  }

  if (type === ACTION_TYPES.COMPONENT_ADD) {
    return applyComponentAdd(file, content, payload);
  }

  if (type === ACTION_TYPES.COMPONENT_REMOVE) {
    return applyComponentRemove(file, content, payload);
  }

  if (type === ACTION_TYPES.ASSET_SET) {
    return applyAssetSet(file, content, payload);
  }

  if (type === ACTION_TYPES.ASSET_REMOVE) {
    return applyAssetRemove(file, content, payload);
  }

  if (type === ACTION_TYPES.ASSET_SYNC) {
    return applyAssetSync(file, content, payload);
  }

  console.log(`Unknown action type \"${action.type}\" in ${file}, skipping.`);
  return content;
}

function applyEntityCreate (file, content, payload) {
  const entityPayload = (payload && typeof payload.entity === 'object') ? payload.entity : payload;
  const id = pickFirst(entityPayload, ['id', 'entityId', 'targetId']);
  const tagName = pickFirst(entityPayload, ['tag', 'tagName', 'entityTag']) || 'a-entity';
  const parentId = pickFirst(payload, ['parentId', 'newParentId']);
  const index = asIndex(pickFirst(payload, ['index', 'childIndex']));
  const components = pickFirst(entityPayload, ['components', 'attributes']) || {};

  if (!id) {
    console.log(`entitycreate in ${file} missing id, skipping.`);
    return content;
  }

  const existing = findNodeById(content, id);
  if (existing) {
    console.log(`entitycreate in ${file} skipped because #${id} already exists.`);
    return content;
  }

  const startTag = buildEntityStartTag(tagName, id, components);
  const entityString = `<${tagName}${startTag}></${tagName}>`;
  const inserted = insertIntoParent(content, entityString, {
    parentId,
    index
  });

  if (inserted === content) {
    console.log(`entitycreate for #${id} in ${file} could not find parent, skipping.`);
    return content;
  }

  console.log(`Created #${id} in ${file}.`);
  return inserted;
}

function applyEntityDelete (file, content, payload) {
  const id = pickFirst(payload, ['id', 'entityId', 'targetId']);
  if (!id) {
    console.log(`entitydelete in ${file} missing id, skipping.`);
    return content;
  }

  const node = findNodeById(content, id);
  if (!node) {
    console.log(`entitydelete in ${file} could not find #${id}, skipping.`);
    return content;
  }

  console.log(`Deleted #${id} in ${file}.`);
  return content.slice(0, node.start) + content.slice(node.end);
}

function applyEntityReparent (file, content, payload) {
  const id = pickFirst(payload, ['id', 'entityId', 'targetId']);
  const newParentId = pickFirst(payload, ['newParentId', 'parentId']);
  const index = asIndex(pickFirst(payload, ['index', 'childIndex']));

  if (!id || !newParentId) {
    console.log(`entityreparent in ${file} missing id or parent id, skipping.`);
    return content;
  }

  const sourceNode = findNodeById(content, id);
  const targetNode = findNodeById(content, newParentId);
  if (!sourceNode || !targetNode) {
    console.log(`entityreparent in ${file} missing source or target, skipping.`);
    return content;
  }

  if (sourceNode.start <= targetNode.start && sourceNode.end >= targetNode.end) {
    console.log(`entityreparent in ${file} would create invalid nesting, skipping.`);
    return content;
  }

  const entityString = content.slice(sourceNode.start, sourceNode.end);
  const removed = content.slice(0, sourceNode.start) + content.slice(sourceNode.end);
  const inserted = insertIntoParent(removed, entityString, {
    parentId: newParentId,
    index
  });

  if (inserted === removed) {
    console.log(`entityreparent for #${id} in ${file} could not insert into #${newParentId}.`);
    return content;
  }

  console.log(`Reparented #${id} under #${newParentId} in ${file}.`);
  return inserted;
}

function applyComponentAdd (file, content, payload) {
  const id = pickFirst(payload, ['id', 'entityId', 'targetId']);
  const component = pickFirst(payload, ['component', 'name', 'attribute']);
  const value = pickFirst(payload, ['value', 'componentValue', 'attributeValue']);

  if (!id || !component) {
    console.log(`componentadd in ${file} missing id or component, skipping.`);
    return content;
  }

  return updateNodeStartTag(content, id, (startTag) => {
    const nextStartTag = upsertAttribute(startTag, component, serializeComponentValue(value));
    if (nextStartTag !== startTag) {
      console.log(`Added component ${component} to #${id} in ${file}.`);
    }
    return nextStartTag;
  });
}

function applyComponentRemove (file, content, payload) {
  const id = pickFirst(payload, ['id', 'entityId', 'targetId']);
  const component = pickFirst(payload, ['component', 'name', 'attribute']);

  if (!id || !component) {
    console.log(`componentremove in ${file} missing id or component, skipping.`);
    return content;
  }

  return updateNodeStartTag(content, id, (startTag) => {
    const nextStartTag = removeAttribute(startTag, component);
    if (nextStartTag !== startTag) {
      console.log(`Removed component ${component} from #${id} in ${file}.`);
    }
    return nextStartTag;
  });
}

function applyAssetSet (file, content, payload) {
  const asset = persistAssetForFile(file, normalizeAssetRecord(payload));
  if (!asset || (!asset.id && !asset.src)) {
    console.log(`assetset in ${file} missing id/src, skipping.`);
    return content;
  }

  const withAssets = ensureAssetsContainer(content);
  if (!withAssets.assetsNode) {
    console.log(`assetset in ${file} could not find or create <a-assets>, skipping.`);
    return content;
  }

  const parseResult = parseHtmlNodes(withAssets.content);
  const assetsNode = findAssetsNode(parseResult);
  if (!assetsNode) {
    return withAssets.content;
  }

  const existing = findAssetNode(withAssets.content, assetsNode, asset);
  if (existing) {
    const existingAttrs = getNodeAttributes(withAssets.content, existing);
    const mergedAttrs = Object.assign({}, existingAttrs, asset.attributes || {});
    if (asset.id) {
      mergedAttrs.id = asset.id;
    }
    if (asset.src) {
      mergedAttrs.src = asset.src;
    }

    const nextTagName = asset.tagName || existing.tagName;
    const replacement = buildElementString(nextTagName, mergedAttrs);
    const nextContent = replaceNode(withAssets.content, existing, replacement);
    console.log(`Synced asset ${asset.id || asset.src} in ${file}.`);
    return nextContent;
  }

  const assetString = buildElementString(asset.tagName, asset.attributes, {
    id: asset.id,
    src: asset.src
  });
  const inserted = insertIntoNodeByTag(withAssets.content, 'a-assets', assetString);
  if (inserted === withAssets.content) {
    console.log(`assetset in ${file} could not insert asset, skipping.`);
    return content;
  }

  console.log(`Added asset ${asset.id || asset.src} in ${file}.`);
  return inserted;
}

function applyAssetRemove (file, content, payload) {
  const asset = normalizeAssetRecord(payload);
  if (!asset || (!asset.id && !asset.src)) {
    console.log(`assetremove in ${file} missing id/src, skipping.`);
    return content;
  }

  const parseResult = parseHtmlNodes(content);
  const assetsNode = findAssetsNode(parseResult);
  if (!assetsNode) {
    console.log(`assetremove in ${file} missing <a-assets>, skipping.`);
    return content;
  }

  const target = findAssetNode(content, assetsNode, asset);
  if (!target) {
    console.log(`assetremove in ${file} could not find requested asset, skipping.`);
    return content;
  }

  console.log(`Removed asset ${asset.id || asset.src} in ${file}.`);
  return content.slice(0, target.start) + content.slice(target.end);
}

function applyAssetSync (file, content, payload) {
  const assets = normalizeAssetList(payload)
    .map(asset => persistAssetForFile(file, asset))
    .filter(asset => asset && (asset.id || asset.src));
  const withAssets = ensureAssetsContainer(content, {createWhenMissing: assets.length > 0});
  if (!withAssets.assetsNode) {
    console.log(`assetsync in ${file} has no <a-assets> target, skipping.`);
    return content;
  }

  const assetStrings = assets.map(asset => buildElementString(asset.tagName, asset.attributes, {
    id: asset.id,
    src: asset.src
  }));
  const synced = replaceNodeChildren(withAssets.content, withAssets.assetsNode, assetStrings);
  console.log(`Synced ${assets.length} assets in ${file}.`);
  return synced;
}

function insertIntoParent (content, entityString, options) {
  const parentId = options && options.parentId;
  const index = options && typeof options.index === 'number' ? options.index : null;
  const parseResult = parseHtmlNodes(content);
  let parent = null;

  if (parentId) {
    parent = parseResult.nodes.find(node => node.id === parentId);
  } else {
    parent = parseResult.nodes.find(node => node.tagName === 'a-scene');
  }

  if (!parent) {
    return content;
  }

  return insertIntoNode(content, parent, entityString, index);
}

function insertIntoNodeByTag (content, tagName, childString, index) {
  const parseResult = parseHtmlNodes(content);
  const node = parseResult.nodes.find(candidate => candidate.tagName === tagName);
  if (!node) {
    return content;
  }

  return insertIntoNode(content, node, childString, index);
}

function insertIntoNode (content, parent, childString, index) {
  const insertionIndex = typeof index === 'number' ? index : null;

  if (parent.selfClosing) {
    const startTag = content.slice(parent.start, parent.startTagEnd);
    const openTag = startTag.replace(/\/>$/, '>');
    const closeTag = `</${parent.tagName}>`;
    const child = formatInsertedEntity(childString, getIndentationAt(content, parent.start));
    return content.slice(0, parent.start) + openTag + child + closeTag + content.slice(parent.end);
  }

  const children = parent.children || [];
  let insertionPoint = parent.closeStart;
  if (insertionIndex !== null && insertionIndex >= 0 && insertionIndex < children.length) {
    insertionPoint = children[insertionIndex].start;
  }

  const inserted = formatInsertedEntity(childString, getIndentationAt(content, parent.start));
  return content.slice(0, insertionPoint) + inserted + content.slice(insertionPoint);
}

function updateNodeStartTag (content, id, updater) {
  const node = findNodeById(content, id);
  if (!node) {
    return content;
  }

  const startTag = content.slice(node.start, node.startTagEnd);
  const nextStartTag = updater(startTag);
  if (nextStartTag === startTag) {
    return content;
  }

  return content.slice(0, node.start) + nextStartTag + content.slice(node.startTagEnd);
}

function findNodeById (content, id) {
  const parseResult = parseHtmlNodes(content);
  return parseResult.nodes.find(node => node.id === id) || null;
}

function findAssetsNode (parseResult) {
  const sceneNode = parseResult.nodes.find(node => node.tagName === 'a-scene');
  if (!sceneNode) {
    return null;
  }

  return parseResult.nodes.find(node => node.tagName === 'a-assets' && isNodeWithin(node, sceneNode)) || null;
}

function isNodeWithin (node, parentNode) {
  let current = node;
  while (current) {
    if (current === parentNode) {
      return true;
    }
    current = current.parent;
  }
  return false;
}

function ensureAssetsContainer (content, options) {
  const createWhenMissing = !options || options.createWhenMissing !== false;
  let parseResult = parseHtmlNodes(content);
  let assetsNode = findAssetsNode(parseResult);
  if (assetsNode) {
    return {content, assetsNode};
  }

  if (!createWhenMissing) {
    return {content, assetsNode: null};
  }

  const inserted = insertIntoParent(content, '<a-assets></a-assets>', {index: 0});
  if (inserted === content) {
    return {content, assetsNode: null};
  }

  parseResult = parseHtmlNodes(inserted);
  assetsNode = findAssetsNode(parseResult);
  return {content: inserted, assetsNode};
}

function findAssetNode (content, assetsNode, asset) {
  const candidates = assetsNode.children || [];
  if (!candidates.length) {
    return null;
  }

  if (asset.id) {
    const byId = candidates.find(node => {
      const attributes = getNodeAttributes(content, node);
      return attributes.id === asset.id;
    });
    if (byId) {
      return byId;
    }
  }

  if (asset.src) {
    const bySrc = candidates.find(node => {
      const attributes = getNodeAttributes(content, node);
      if (attributes.src !== asset.src) {
        return false;
      }
      if (!asset.tagName) {
        return true;
      }
      return node.tagName === asset.tagName;
    });
    if (bySrc) {
      return bySrc;
    }
  }

  return null;
}

function normalizeAssetList (payload) {
  let records = [];
  if (Array.isArray(payload)) {
    records = payload;
  } else {
    records = pickFirst(payload, ['assets', 'items', 'children', 'snapshot']) || [];
  }

  if (!Array.isArray(records)) {
    records = [];
  }

  return records
    .map(normalizeAssetRecord)
    .filter(record => record && (record.id || record.src || record.sourcePath || record.source));
}

function normalizeAssetRecord (payload) {
  if (!payload || typeof payload !== 'object') {
    return null;
  }

  const id = pickFirst(payload, ['id', 'assetId']);
  const src = pickFirst(payload, ['src', 'url', 'href']);
  const source = pickFirst(payload, ['source', 'originalSource']);
  const sourcePath = pickFirst(payload, ['sourcePath', 'filePath', 'localPath', 'absolutePath']);
  const attributes = pickFirst(payload, ['attributes', 'attrs']);
  const tagName = sanitizeTagName(pickFirst(payload, ['tagName', 'tag', 'element'])) || 'img';

  return {
    id: id !== undefined && id !== null && id !== '' ? String(id) : null,
    src: src !== undefined && src !== null && src !== '' ? String(src) : null,
    source: source !== undefined && source !== null && source !== '' ? String(source) : null,
    sourcePath: sourcePath !== undefined && sourcePath !== null && sourcePath !== '' ? String(sourcePath) : null,
    tagName,
    attributes: attributes && typeof attributes === 'object' ? attributes : {}
  };
}

function persistAssetForFile (file, asset) {
  if (!asset || typeof asset !== 'object') {
    return asset;
  }

  const persisted = Object.assign({}, asset, {
    attributes: Object.assign({}, asset.attributes || {})
  });

  const localPath = resolveLocalSourcePath(asset.sourcePath || asset.source);
  if (!localPath || !fs.existsSync(localPath)) {
    return persisted;
  }

  const htmlDir = path.dirname(path.resolve(file));
  const assetDir = path.join(htmlDir, 'asset');

  try {
    fs.mkdirSync(assetDir, {recursive: true});
  } catch (error) {
    console.log(`Failed to create asset directory: ${error.message}`);
    return persisted;
  }

  const ext = path.extname(localPath) || '';
  const baseName = persisted.id
    ? sanitizeFileName(persisted.id)
    : sanitizeFileName(path.basename(localPath, ext)) + '-' + shortHash(localPath);
  const destPath = path.join(assetDir, baseName + ext.toLowerCase());

  try {
    fs.copyFileSync(localPath, destPath);
  } catch (error) {
    console.log(`Failed to copy asset ${localPath}: ${error.message}`);
    return persisted;
  }

  persisted.src = 'asset/' + path.basename(destPath);
  return persisted;
}

function resolveLocalSourcePath (source) {
  if (!source) {
    return null;
  }

  let candidate = String(source).trim();

  if (!candidate || /^blob:/i.test(candidate) || /^data:/i.test(candidate) || /^https?:\/\//i.test(candidate)) {
    return null;
  }

  if (candidate.startsWith('file://')) {
    candidate = candidate.replace(/^file:\/\//i, '');
    if (process.platform === 'win32' && /^\/[A-Za-z]:/.test(candidate)) {
      candidate = candidate.slice(1);
    }
    try {
      candidate = decodeURIComponent(candidate);
    } catch (e) {
      // use as-is
    }
  }

  if (process.platform === 'win32' && /^\/[A-Za-z]:[\\/]/.test(candidate)) {
    candidate = candidate.slice(1);
  }

  candidate = candidate.split(/[?#]/)[0];

  if (!path.isAbsolute(candidate)) {
    return null;
  }

  return path.normalize(candidate);
}

function sanitizeFileName (value) {
  return String(value || '')
    .trim()
    .replace(/[\\\/:*?"<>|\s]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase() || 'asset';
}

function shortHash (value) {
  return crypto.createHash('md5').update(String(value)).digest('hex').slice(0, 8);
}

function sanitizeTagName (tagName) {
  if (!tagName) {
    return null;
  }

  const candidate = String(tagName).trim().toLowerCase();
  if (!candidate) {
    return null;
  }

  if (!/^[a-z][\w:-]*$/.test(candidate)) {
    return null;
  }

  return candidate;
}

function getNodeAttributes (content, node) {
  const startTag = content.slice(node.start, node.startTagEnd);
  const match = /^<([a-zA-Z][\w:-]*)\b([^>]*?)\/?>(?:\s*)$/.exec(startTag);
  if (!match) {
    return {};
  }
  return parseAttributes(match[2] || '');
}

function buildElementString (tagName, attributes, fixedAttributes) {
  const safeTag = sanitizeTagName(tagName) || 'img';
  const merged = Object.assign({}, attributes || {});
  if (fixedAttributes && fixedAttributes.id) {
    merged.id = fixedAttributes.id;
  }
  if (fixedAttributes && fixedAttributes.src) {
    merged.src = fixedAttributes.src;
  }

  const attributeNames = Object.keys(merged)
    .filter(name => merged[name] !== undefined && merged[name] !== null && merged[name] !== '')
    .sort((a, b) => {
      if (a === 'id') {
        return -1;
      }
      if (b === 'id') {
        return 1;
      }
      if (a === 'src') {
        return -1;
      }
      if (b === 'src') {
        return 1;
      }
      return a.localeCompare(b);
    });

  const attributeString = attributeNames
    .map(name => ` ${name}="${escapeAttributeValue(merged[name])}"`)
    .join('');

  if (VOID_TAGS.has(safeTag)) {
    return `<${safeTag}${attributeString}>`;
  }

  return `<${safeTag}${attributeString}></${safeTag}>`;
}

function replaceNodeChildren (content, node, childStrings) {
  const normalized = Array.isArray(childStrings) ? childStrings : [];
  const parentIndentation = getIndentationAt(content, node.start);
  const childrenMarkup = normalized.length
    ? formatInsertedChildren(normalized, parentIndentation)
    : '';

  if (node.selfClosing) {
    if (!normalized.length) {
      return content;
    }

    const startTag = content.slice(node.start, node.startTagEnd);
    const openTag = startTag.replace(/\/>$/, '>');
    const closeTag = `</${node.tagName}>`;
    return content.slice(0, node.start) + openTag + childrenMarkup + closeTag + content.slice(node.end);
  }

  return content.slice(0, node.startTagEnd) + childrenMarkup + content.slice(node.closeStart);
}

function replaceNode (content, node, replacement) {
  return content.slice(0, node.start) + replacement + content.slice(node.end);
}

function parseHtmlNodes (content) {
  const nodes = [];
  const stack = [];
  const tagRegex = /<!--[\s\S]*?-->|<\/?([a-zA-Z][\w:-]*)\b([^>]*?)\/?>/g;
  let match;

  while ((match = tagRegex.exec(content)) !== null) {
    const fullTag = match[0];
    if (fullTag.startsWith('<!--')) {
      continue;
    }

    const tagName = match[1];
    const isClosing = fullTag.startsWith('</');
    const selfClosing = /\/>$/.test(fullTag);

    if (isClosing) {
      for (let i = stack.length - 1; i >= 0; i--) {
        const candidate = stack[i];
        if (candidate.tagName === tagName) {
          stack.splice(i, 1);
          candidate.closeStart = match.index;
          candidate.end = match.index + fullTag.length;
          break;
        }
      }
      continue;
    }

    const attributes = parseAttributes(match[2] || '');
    const parent = stack.length ? stack[stack.length - 1] : null;
    const node = {
      tagName,
      id: attributes.id || null,
      start: match.index,
      startTagEnd: match.index + fullTag.length,
      closeStart: match.index + fullTag.length,
      end: match.index + fullTag.length,
      selfClosing,
      parent,
      children: []
    };

    if (parent) {
      parent.children.push(node);
    }

    nodes.push(node);

    if (!selfClosing) {
      stack.push(node);
    }
  }

  return {nodes};
}

function parseAttributes (attributeString) {
  const attributes = {};
  const attrRegex = /([^\s=\/>]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'>]+))?/g;
  let match;

  while ((match = attrRegex.exec(attributeString)) !== null) {
    const name = match[1];
    let value = match[2] || '';
    if ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith('\'') && value.endsWith('\''))) {
      value = value.slice(1, -1);
    }
    attributes[name] = value;
  }

  return attributes;
}

function buildEntityStartTag (tagName, id, components) {
  let attrs = ` id=\"${escapeAttributeValue(id)}\"`;
  Object.keys(components).forEach(component => {
    const serialized = serializeComponentValue(components[component]);
    attrs += ` ${component}=\"${escapeAttributeValue(serialized)}\"`;
  });
  return attrs;
}

function upsertAttribute (startTag, name, value) {
  const escaped = escapeRegExp(name);
  const quotedPattern = new RegExp(`\\s${escaped}=\"[^\"]*\"`);
  const singleQuotedPattern = new RegExp(`\\s${escaped}=\'[^\']*\'`);
  const barePattern = new RegExp(`\\s${escaped}(?=\\s|>|/>)`);

  if (quotedPattern.test(startTag)) {
    return startTag.replace(quotedPattern, ` ${name}=\"${value}\"`);
  }

  if (singleQuotedPattern.test(startTag)) {
    return startTag.replace(singleQuotedPattern, ` ${name}=\"${value}\"`);
  }

  if (barePattern.test(startTag)) {
    return startTag.replace(barePattern, ` ${name}=\"${value}\"`);
  }

  return startTag.replace(/\s*\/?>(?=\s*$)/, ` ${name}=\"${value}\"$&`);
}

function removeAttribute (startTag, name) {
  const escaped = escapeRegExp(name);
  const patterns = [
    new RegExp(`\\s${escaped}=\"[^\"]*\"`, 'g'),
    new RegExp(`\\s${escaped}=\'[^\']*\'`, 'g'),
    new RegExp(`\\s${escaped}(?=\\s|>|/>)`, 'g')
  ];
  let next = startTag;
  patterns.forEach(pattern => {
    next = next.replace(pattern, '');
  });
  return next;
}

function serializeComponentValue (value) {
  if (value === undefined || value === null) {
    return '';
  }

  if (Array.isArray(value)) {
    return value.map(serializePropertyValue).join(' ');
  }

  if (typeof value === 'object') {
    if (isVectorLike(value)) {
      return ['x', 'y', 'z', 'w']
        .filter(key => value[key] !== undefined && value[key] !== null)
        .map(key => serializePropertyValue(value[key]))
        .join(' ');
    }

    return Object.keys(value)
      .filter(key => value[key] !== undefined)
      .map(key => `${key}: ${serializePropertyValue(value[key])}`)
      .join('; ');
  }

  return String(value);
}

function serializePropertyValue (value) {
  if (value === undefined || value === null) {
    return '';
  }

  if (Array.isArray(value)) {
    return value.map(serializePropertyValue).join(' ');
  }

  if (typeof value === 'object') {
    if (isVectorLike(value)) {
      return ['x', 'y', 'z', 'w']
        .filter(key => value[key] !== undefined && value[key] !== null)
        .map(key => serializePropertyValue(value[key]))
        .join(' ');
    }

    return JSON.stringify(value);
  }

  return String(value);
}

function isVectorLike (value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }

  const keys = Object.keys(value);
  if (!keys.length) {
    return false;
  }

  return keys.every(key => key === 'x' || key === 'y' || key === 'z' || key === 'w');
}

function escapeAttributeValue (value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;');
}

function formatInsertedEntity (entityString, parentIndentation) {
  return formatInsertedChildren([entityString], parentIndentation);
}

function formatInsertedChildren (childrenStrings, parentIndentation) {
  const childIndent = `${parentIndentation}  `;
  const normalized = (childrenStrings || []).map(child => {
    const trimmed = String(child).trim();
    return trimmed.split('\n').map(line => {
      if (!line.trim()) {
        return line;
      }
      return `${childIndent}${line.trim()}`;
    }).join('\n');
  }).filter(Boolean);

  if (!normalized.length) {
    return '';
  }

  const indented = normalized.join('\n');
  return `\n${indented}\n${parentIndentation}`;
}

function getIndentationAt (content, index) {
  const lineStart = content.lastIndexOf('\n', index - 1) + 1;
  const line = content.slice(lineStart, index);
  const match = /^(\s*)/.exec(line);
  return match ? match[1] : '';
}

function pickFirst (obj, keys) {
  if (!obj || typeof obj !== 'object') {
    return undefined;
  }

  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    if (obj[key] !== undefined && obj[key] !== null) {
      return obj[key];
    }
  }

  return undefined;
}

function asIndex (value) {
  if (value === undefined || value === null || value === '') {
    return null;
  }

  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    return null;
  }

  return Math.max(0, Math.floor(parsed));
}

function escapeRegExp (value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * What files to edit, can be passed in as glob string.
 */
function getWorkingFiles () {
  let files = [];
  let patterns = [];

  if (process.argv.length <= 2) {
    patterns = ['**/*.html'];
  } else {
    process.argv.slice(2).forEach(val => {
      if (fs.existsSync(val) && fs.lstatSync(val).isDirectory()) {
        if (!val.endsWith('/')) { val += '/'; }
        val += '**/*.html';
      }
      patterns.push(val);
    });
  }

  patterns.forEach(pattern => {
    files = files.concat(glob.sync(pattern, {ignore: excludes}));
  });

  return files;
}

if (process.env.NODE_ENV !== 'test') {
  const PORT = 51234;
  app.listen(PORT, () => {
    console.log(`Watching for messages from Inspector on localhost:${PORT}.`);
    if (autoSave) {
      console.log('Auto-save enabled.');
    }
  });

  files = getWorkingFiles();
  console.log('Found HTML files:', files);
  if (!files.length) {
    throw new Error(
      'No HTML files found. ' +
      'Try passing a directory or wildcard pointing to HTML files (e.g., **/*.html).');
  }
}
