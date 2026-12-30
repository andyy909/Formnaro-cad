"""Independent assembly checks using the FreeCAD reader shipped with Windows."""
import hashlib
import json
from pathlib import Path
import sys

import FreeCAD as App
import Part


def require(condition, message):
    if not condition:
        raise ValueError(message)


def assembly(stream):
    header = stream.read(64)
    require(header[:8] == b'FNPACK\r\n', 'Wrong container')
    size = int.from_bytes(header[12:16], 'little')
    require(0 < size <= 16 * 1024**2, 'Invalid index length')
    data = stream.read(size)
    require(hashlib.sha256(data).digest() == header[16:48], 'Changed index')
    index = json.loads(data)
    blocks = {b['sha256']: b for b in index['blocks']}
    nodes = index['project']['nodes']

    def shape(node, transform=None):
        key = node['brep']['sha256']
        block = blocks[key]
        stream.seek(64 + size + block['offset'])
        brep = stream.read(block['bytes'])
        require(hashlib.sha256(brep).hexdigest() == key, 'Damaged BRep')
        result = Part.Shape()
        result.importBrepFromString(brep.decode('ascii'))
        if transform is False:
            return result
        t = transform if transform is not None else node['transform']
        matrix = App.Matrix(*[t[i + j * 4] for i in range(4) for j in range(4)])
        result.transformShape(matrix, True, True)
        return result

    return nodes, shape


def meshes(stream, target):
    nodes, shape = assembly(stream)
    seen = set()
    with open(target, 'w', encoding='utf8') as out:
        for node in nodes:
            key = node['brep']['sha256']
            if key in seen:
                continue
            seen.add(key)
            vertices, triangles = shape(node, False).tessellate(0.1)
            require(vertices and triangles, 'Missing surface ' + key)
            out.write(json.dumps([key, {
                'vertices': [v for point in vertices for v in point],
                'triangles': [v for face in triangles for v in face],
            }], separators=(',', ':')) + '\n')


def intersections(stream, jobs, output):
    nodes, shape = assembly(stream)
    indexed = {n['id']: n for n in nodes}
    with open(jobs, encoding='utf8') as file:
        candidates = json.load(file)
    with open(output, 'w', encoding='utf8') as file:
        for item in candidates:
            solids = []
            for side in ['left', 'right']:
                node = indexed[item[side + 'Id']]
                body = shape(node, item.pop(side))
                top = item.pop(side + 'Top', None)
                if top is not None:
                    b = body.BoundBox
                    if top <= b.ZMin:
                        break
                    if top < b.ZMax:
                        box = Part.makeBox(b.XLength+2, b.YLength+2, top-b.ZMin+1,
                                           App.Vector(b.XMin-1,b.YMin-1,b.ZMin-1))
                        body = body.common(box)
                solids.append(body)
            volume = 0
            if len(solids) == 2 and solids[0].BoundBox.intersect(solids[1].BoundBox):
                overlap = solids[0].common(solids[1])
                require(overlap.isValid(), 'Invalid Boolean result for ' + item['text'])
                volume = sum(abs(s.Volume) for s in overlap.Solids)
            file.write(json.dumps({**item, 'volume': volume}) + '\n')
            file.flush()


def verify(stream):
    nodes, shape = assembly(stream)

    def unique(name):
        matches = [n for n in nodes if n['name'] == name]
        require(len(matches) == 1, 'Expected exactly one part: ' + name)
        return matches[0]

    names = {
        'case': 'S · Kompaktsteuerung', 'door': 'S · Schaltschranktür',
        'base': 'Sockel · Mantel mit Lagerträger', 'grille': 'S · Lamellen und Türscharniere',
        'ports': 'S · Steckkupplungen am Sockel und am Schrank',
        'power': 'S · Leistung', 'bus': 'S · Feldbus',
    }
    selected = {k: unique(name) for k, name in names.items()}
    parts = {k: shape(n) for k, n in selected.items()}
    tested = ['grille', 'ports', 'power', 'bus']
    for k in tested:
        require(parts[k].isValid(), k + ' invalid')
        parts[k].check(True)

    def contacts(k, target):
        return sum(s.distToShape(parts[target])[0] <= 1e-5 for s in parts[k].Solids)

    require(len(parts['grille'].Solids) == 6 and contacts('grille', 'case') >= 4
            and contacts('grille', 'door') >= 2, 'Detached vents or hinges')
    require(len(parts['ports'].Solids) == 4 and contacts('ports', 'case') == 2
            and contacts('ports', 'base') == 2, 'Detached connectors')
    connected = []
    for cable in ('power', 'bus'):
        ends = [i for i, s in enumerate(parts['ports'].Solids)
                if parts[cable].distToShape(s)[0] <= 1e-5]
        require(len(ends) == 2, 'Detached cable: ' + cable)
        connected.extend(ends)
    require(len(set(connected)) == 4, 'Duplicate cable connection')
    comparisons = 0
    for node in nodes:
        other = shape(node)
        for k in tested:
            if node['id'] == selected[k]['id'] or not parts[k].BoundBox.intersect(other.BoundBox):
                continue
            overlap = sum(abs(s.Volume) for s in parts[k].common(other).Solids)
            require(overlap < 1e-5, k + ' intersects ' + node['name'] + ' (mm3): ' + str(overlap))
            comparisons += 1
    require(comparisons > 0, 'No collision pairs')
    print(json.dumps({'nodes': len(nodes), 'checkedParts': len(tested),
                      'connectedPorts': len(connected), 'intersectionChecks': comparisons}))


if __name__ == '__main__':
    with Path(sys.argv[1]).open('rb') as source:
        if len(sys.argv) == 4:
            intersections(source, sys.argv[2], sys.argv[3])
        elif len(sys.argv) == 3:
            meshes(source, sys.argv[2])
        else:
            verify(source)
