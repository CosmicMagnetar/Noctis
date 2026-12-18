"""Builds the chibi character kit for the 3D office and exports it as one .glb.

Run:  /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup --python assets/gen/chibi_blend.py -- ui/office3d/models/chibi.glb

Everything is generated here (no source art), so the output is ours to ship.
The kit holds one rig and every swappable part as its own mesh, all bound to the rig:
  Body, Head            skin
  Hair_<style>          hair styles
  Top_<kind>            tops (made from the body surface, so they always fit)
  Bottom_<kind>         pants, shorts, skirt, dress skirt
  Shoe_<kind>           sneakers, boots
  Extra_<kind>          hood, coat tails
The app shows one mesh per slot and tints it; faces (eyes, mouth, brows) and hats are drawn in the app.
Blender is Z up and -Y forward; the glTF exporter turns that into Y up, +Z forward.
"""
import bpy, bmesh, math, sys
from mathutils import Vector

OUT = sys.argv[sys.argv.index('--') + 1] if '--' in sys.argv else '/tmp/chibi.glb'

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene

def activate(obj):
    for o in bpy.context.view_layer.objects:
        o.select_set(False)
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj

def apply_mods(obj):
    activate(obj)
    for m in list(obj.modifiers):
        if m.type != 'ARMATURE':
            bpy.ops.object.modifier_apply(modifier=m.name)

def material(name):
    m = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    return m

def link(obj):
    scene.collection.objects.link(obj)
    return obj

def smooth(obj):
    for p in obj.data.polygons:
        p.use_smooth = True

# ---------------------------------------------------------------- skeleton

# Cozy proportions: a big round head on a short, soft body (about 2.3 heads tall).
HEAD_C = Vector((0, 0, 1.2))
R = 0.33  # head radius

# Joint positions (x, y, z). The left side is +x.
J = {
    'pelvis': (0, 0, 0.50), 'belly': (0, 0.005, 0.60), 'chest': (0, 0, 0.72), 'neck0': (0, 0, 0.83), 'neck1': (0, 0, 0.885), 'neck2': (0, 0.01, 0.97),
    'shoulder.L': (0.125, 0, 0.785), 'elbow.L': (0.185, 0.005, 0.625), 'wrist.L': (0.21, 0, 0.495), 'hand.L': (0.218, -0.008, 0.44),
    'hip.L': (0.072, 0, 0.465), 'knee.L': (0.082, -0.005, 0.27), 'ankle.L': (0.088, 0, 0.085), 'toe.L': (0.088, -0.075, 0.045),
}
for k in list(J):
    if k.endswith('.L'):
        x, y, z = J[k]
        J[k[:-2] + '.R'] = (-x, y, z)

# ---------------------------------------------------------------- body (skin modifier, one smooth piece)

names = list(J)
idx = {n: i for i, n in enumerate(names)}
radius = {
    'pelvis': 0.122, 'belly': 0.124, 'chest': 0.118, 'neck0': 0.062, 'neck1': 0.056, 'neck2': 0.06,
    'shoulder': 0.052, 'elbow': 0.044, 'wrist': 0.038, 'hand': 0.05,
    'hip': 0.072, 'knee': 0.058, 'ankle': 0.05, 'toe': 0.054,
}
edges = [('pelvis', 'belly'), ('belly', 'chest'), ('chest', 'neck0'), ('neck0', 'neck1'), ('neck1', 'neck2')]  # neck2 sits inside the head, so the neck never shows a gap
for s in ('L', 'R'):
    edges += [('chest', f'shoulder.{s}'), (f'shoulder.{s}', f'elbow.{s}'), (f'elbow.{s}', f'wrist.{s}'), (f'wrist.{s}', f'hand.{s}'),
              ('pelvis', f'hip.{s}'), (f'hip.{s}', f'knee.{s}'), (f'knee.{s}', f'ankle.{s}'), (f'ankle.{s}', f'toe.{s}')]
me = bpy.data.meshes.new('Body')
me.from_pydata([J[n] for n in names], [(idx[a], idx[b]) for a, b in edges], [])
body = link(bpy.data.objects.new('Body', me))
skin = body.modifiers.new('skin', 'SKIN')
skin.use_smooth_shade = True
skin.branch_smoothing = 0.6
for n, i in idx.items():
    r = radius[n.split('.')[0]]
    body.data.skin_vertices[0].data[i].radius = (r, r * (0.82 if n in ('pelvis', 'belly', 'chest') else 1))
body.data.skin_vertices[0].data[idx['pelvis']].use_root = True
sub = body.modifiers.new('sub', 'SUBSURF')
sub.levels = sub.render_levels = 2
apply_mods(body)
smooth(body)
body.data.materials.append(material('Skin'))

# ---------------------------------------------------------------- head: big, soft, a small chin

bpy.ops.mesh.primitive_uv_sphere_add(segments=36, ring_count=24, radius=R, location=HEAD_C)
head = bpy.context.active_object
head.name = head.data.name = 'Head'
for v in head.data.vertices:
    x, y, z = v.co  # local to the head centre
    t = max(0.0, -z / R)  # 0 at the middle, 1 at the bottom
    k = 1 - 0.14 * t * t
    front = max(0.0, -y / R)
    v.co.x = x * k * 1.05 * (1 + 0.03 * front * (1 - abs(z / R)))  # wider, softly puffed cheeks
    v.co.y = y * (1 - 0.08 * t * t) * (0.97 if y > 0 else 1)          # a little flatter at the back
    v.co.z = z * (0.92 if z < 0 else 0.97)
smooth(head)
head.data.materials.append(material('Skin'))
# Small ears, joined to the head.
for s in (1, -1):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=16, ring_count=10, radius=0.055, location=HEAD_C + Vector((s * R * 1.02, 0.01, -0.03)))
    ear = bpy.context.active_object
    ear.scale = (0.5, 0.75, 1)
    bpy.ops.object.transform_apply(scale=True)
    smooth(ear)
    ear.data.materials.append(material('Skin'))
    activate(head); ear.select_set(True); head.select_set(True)
    bpy.context.view_layer.objects.active = head
    bpy.ops.object.join()
m = head.modifiers.new('sub', 'SUBSURF'); m.levels = 1
apply_mods(head)

# ---------------------------------------------------------------- rig

arm_data = bpy.data.armatures.new('Rig')
rig = link(bpy.data.objects.new('Rig', arm_data))
activate(rig)
bpy.ops.object.mode_set(mode='EDIT')
eb = arm_data.edit_bones
def bone(name, a, b, parent=None, connect=False):
    e = eb.new(name)
    e.head = Vector(a); e.tail = Vector(b)
    e.roll = 0
    if parent:
        e.parent = eb[parent]; e.use_connect = connect
    return e
bone('hips', (0, 0, 0.46), J['belly'])
bone('spine', J['belly'], J['chest'], 'hips', True)
bone('chest', J['chest'], J['neck0'], 'spine', True)
bone('neck', J['neck0'], J['neck1'], 'chest', True)
bone('head', J['neck1'], (0, 0, HEAD_C.z + R), 'neck', True)
for s in ('L', 'R'):
    bone(f'upper_arm.{s}', J[f'shoulder.{s}'], J[f'elbow.{s}'], 'chest')
    bone(f'forearm.{s}', J[f'elbow.{s}'], J[f'wrist.{s}'], f'upper_arm.{s}', True)
    bone(f'hand.{s}', J[f'wrist.{s}'], J[f'hand.{s}'], f'forearm.{s}', True)
    bone(f'thigh.{s}', J[f'hip.{s}'], J[f'knee.{s}'], 'hips')
    bone(f'shin.{s}', J[f'knee.{s}'], J[f'ankle.{s}'], f'thigh.{s}', True)
    bone(f'foot.{s}', J[f'ankle.{s}'], J[f'toe.{s}'], f'shin.{s}', True)
# Hair bones off the head, so tails and long hair can swing (the app springs them as the character moves).
def _scalp(az, el, r):
    return tuple(HEAD_C + Vector((math.sin(az) * math.cos(el), -math.cos(az) * math.cos(el), math.sin(el))) * R * r)
for s, side in ((1, 'L'), (-1, 'R')):
    bone(f'tail.{side}', _scalp(s * 1.75, 0.35, 1.12), tuple(HEAD_C + Vector((s * 0.42, 0.08, -0.62))), 'head')
bone('tail.C', _scalp(math.pi, 0.45, 1.12), tuple(HEAD_C + Vector((0, 0.36, -0.62))), 'head')
bone('hair.back', tuple(HEAD_C + Vector((0, R * 0.7, -R * 0.3))), tuple(HEAD_C + Vector((0, R * 0.8, -R * 2.2))), 'head')
# Same roll on every bone so the app can bend all of them about local X.
for e in eb:
    e.align_roll(Vector((0, -1, 0)) if abs(e.vector.normalized().z) > 0.5 else Vector((0, 0, 1)))
bpy.ops.object.mode_set(mode='OBJECT')

def bind_auto(obj):
    activate(obj); rig.select_set(True)
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.parent_set(type='ARMATURE_AUTO')

def bind_to(obj, bone_name):
    """Rigid: every vertex follows one bone."""
    obj.parent = rig
    vg = obj.vertex_groups.new(name=bone_name)
    vg.add([v.index for v in obj.data.vertices], 1.0, 'REPLACE')
    obj.modifiers.new('rig', 'ARMATURE').object = rig

bind_auto(body)
bind_to(head, 'head')

# ---------------------------------------------------------------- clothes cut from the body surface

def from_body(name, keep, push, mat, cuts=()):
    """Copies the body, keeps the vertices `keep(co)` says yes to, and moves it out along the normals.
    `cuts` are (point, normal) planes sliced into the mesh first, so hems run along a clean line
    instead of stepping from vertex to vertex."""
    me = body.data.copy()
    obj = link(bpy.data.objects.new(name, me))
    obj.parent = rig
    for vg in body.vertex_groups:
        obj.vertex_groups.new(name=vg.name)
    # Copying the mesh keeps the weights; the groups above give them names again.
    obj.modifiers.new('rig', 'ARMATURE').object = rig
    bm = bmesh.new(); bm.from_mesh(me)
    for co, no in cuts:
        geom = bm.verts[:] + bm.edges[:] + bm.faces[:]
        bmesh.ops.bisect_plane(bm, geom=geom, plane_co=Vector(co), plane_no=Vector(no), dist=1e-5)
    bm.verts.ensure_lookup_table()
    gone = [v for v in bm.verts if not keep(v.co)]
    bmesh.ops.delete(bm, geom=gone, context='VERTS')
    # Bits the cuts left floating (a slice of a hand, say) go too: keep only the biggest piece.
    pieces, seen = [], set()
    for v in bm.verts:
        if v in seen:
            continue
        stack, piece = [v], []
        seen.add(v)
        while stack:
            a = stack.pop(); piece.append(a)
            for e in a.link_edges:
                b = e.other_vert(a)
                if b not in seen:
                    seen.add(b); stack.append(b)
        pieces.append(piece)
    pieces.sort(key=len, reverse=True)
    small = [v for piece in pieces[1:] if len(piece) < 40 for v in piece]
    if small:
        bmesh.ops.delete(bm, geom=small, context='VERTS')
    bm.normal_update()
    for v in bm.verts:
        v.co += v.normal * push
    bm.to_mesh(me); bm.free()
    me.materials.clear(); me.materials.append(material(mat))
    smooth(obj)
    return obj

EPS = 1e-4
arm_x = 0.13
def is_arm(co):
    return abs(co.x) > arm_x and co.z > 0.42
def torso(co):
    return co.z > 0.455 - EPS and co.z < 0.845 + EPS
def along(a, b, t):
    """The point t of the way from joint a to joint b, and the direction back toward a."""
    pa, pb = Vector(J[a]), Vector(J[b])
    return pa + (pb - pa) * t, (pa - pb).normalized()
def sleeve(a, b, t):
    """Keep-test and cut planes for a sleeve that ends t of the way from joint a to joint b (both arms)."""
    planes = []
    for s in ('L', 'R'):
        p, n = along(f'{a}.{s}', f'{b}.{s}', t)
        planes.append((p, n))
    def keep(co):
        side = planes[0] if co.x > 0 else planes[1]
        return (co - side[0]).dot(side[1]) > -EPS
    return keep, planes
H = lambda z: ((0, 0, z), (0, 0, 1))  # a level cut at height z
tee_keep, tee_cut = sleeve('shoulder', 'elbow', 0.55)
long_keep, long_cut = sleeve('elbow', 'wrist', 0.9)
from_body('Top_tee', lambda c: torso(c) and (not is_arm(c) or tee_keep(c)), 0.019, 'Top', [H(0.455), H(0.845), *tee_cut])
from_body('Top_long', lambda c: torso(c) and (not is_arm(c) or long_keep(c)), 0.019, 'Top', [H(0.455), H(0.845), *long_cut])
from_body('Top_vest', lambda c: torso(c) and not is_arm(c) and c.z < 0.8 + EPS, 0.025, 'Bottom', [H(0.455), H(0.8)])  # overalls bib, worn over a tee
def legs(c):
    return c.z < 0.575 + EPS and not is_arm(c)
from_body('Bottom_pants', lambda c: legs(c) and c.z > 0.1 - EPS, 0.014, 'Bottom', [H(0.575), H(0.1)])
from_body('Bottom_shorts', lambda c: legs(c) and c.z > 0.33 - EPS, 0.016, 'Bottom', [H(0.575), H(0.33)])
from_body('Shoe_sneakers', lambda c: c.z < 0.125 + EPS and not is_arm(c), 0.022, 'Shoe', [H(0.125)])
from_body('Shoe_boots', lambda c: c.z < 0.21 + EPS and not is_arm(c), 0.024, 'Shoe', [H(0.21)])

def bind_skirt(obj, z_top, z_bottom, back=0.45):
    """Skirts follow the hips at the waist and the thighs toward the hem, so they drape over the lap when sitting."""
    obj.parent = rig
    g = {n: obj.vertex_groups.new(name=n) for n in ('hips', 'thigh.L', 'thigh.R')}
    for v in obj.data.vertices:
        t = min(1.0, max(0.0, (z_top - v.co.z) / (z_top - z_bottom)))
        t = t * t * (3 - 2 * t)
        if v.co.y > 0:  # the back moves less, so it doesn't swing up through the seat
            t *= back
        left = min(1.0, max(0.0, 0.5 + v.co.x / 0.12))
        g['hips'].add([v.index], 1 - t, 'REPLACE')
        g['thigh.L'].add([v.index], t * left, 'REPLACE')
        g['thigh.R'].add([v.index], t * (1 - left), 'REPLACE')
    obj.modifiers.new('rig', 'ARMATURE').object = rig

def flare(name, z_top, z_bottom, r_top, r_bottom, mat, front_open=False):
    """A skirt or coat tail: a smooth flared tube that follows the hips."""
    bm = bmesh.new()
    rings, seg = 6, 40
    rows = []
    for i in range(rings + 1):
        t = i / rings
        z = z_top + (z_bottom - z_top) * t
        r = r_top + (r_bottom - r_top) * (t ** 0.8)
        row = []
        for j in range(seg):
            a = j / seg * math.tau
            wob = 1 + 0.025 * math.sin(a * 8) * t  # soft folds toward the hem
            row.append(bm.verts.new((math.sin(a) * r * wob, math.cos(a) * r * 0.85 * wob, z)))
        rows.append(row)
    for i in range(rings):
        for j in range(seg):
            a = j / seg * math.tau
            if front_open and math.cos(a) < -0.85:
                continue  # leave the front open (the front is -y, so cos(a) near -1)
            bm.faces.new((rows[i][j], rows[i][(j + 1) % seg], rows[i + 1][(j + 1) % seg], rows[i + 1][j]))
    me = bpy.data.meshes.new(name); bm.to_mesh(me); bm.free()
    obj = link(bpy.data.objects.new(name, me))
    mod = obj.modifiers.new('sub', 'SUBSURF'); mod.levels = 1
    apply_mods(obj)
    me.materials.append(material(mat))
    smooth(obj)
    bind_skirt(obj, z_top, z_bottom)
    return obj

flare('Bottom_skirt', 0.56, 0.34, 0.118, 0.21, 'Bottom')
flare('Bottom_dress', 0.6, 0.27, 0.122, 0.26, 'Top')
flare('Extra_coat', 0.62, 0.2, 0.135, 0.22, 'Coat', front_open=True)

# Hood: a soft roll around the back of the neck.
bpy.ops.mesh.primitive_torus_add(major_radius=0.085, minor_radius=0.04, major_segments=32, minor_segments=12, location=(0, 0.035, 0.85))
hood = bpy.context.active_object
hood.name = hood.data.name = 'Extra_hood'
hood.rotation_euler = (math.radians(-20), 0, 0)
hood.scale = (1.15, 1, 0.8)
bpy.ops.object.transform_apply(rotation=True, scale=True)
smooth(hood); hood.data.materials.append(material('Top'))
bind_to(hood, 'chest')

# ---------------------------------------------------------------- hair

def scalp(az, el, r=1.04):
    """A point on the head: az around (0 = front, + = left), el up from the equator, r in head radii."""
    return HEAD_C + Vector((math.sin(az) * math.cos(el), -math.cos(az) * math.cos(el), math.sin(el))) * R * r

def lock(points, width, taper=(1.0, 0.15), flat=0.7):
    """A tapered lock of hair along a smooth curve through `points`."""
    cu = bpy.data.curves.new('lock', 'CURVE')
    cu.dimensions = '3D'
    cu.bevel_depth = width
    cu.bevel_resolution = 4
    cu.resolution_u = 10
    cu.use_fill_caps = True
    sp = cu.splines.new('NURBS')
    sp.points.add(len(points) - 1)
    for i, p in enumerate(points):
        t = i / (len(points) - 1)
        sp.points[i].co = (*p, 1)
        sp.points[i].radius = taper[0] + (taper[1] - taper[0]) * t
    sp.order_u = min(4, len(points))
    sp.use_endpoint_u = True
    obj = link(bpy.data.objects.new('lock', cu))
    activate(obj)
    bpy.ops.object.convert(target='MESH')
    obj = bpy.context.active_object
    # Flatten across the lock's sideways direction for that ribbon-like anime look.
    if flat < 1:
        for v in obj.data.vertices:
            d = v.co - HEAD_C
            out = Vector((d.x, d.y, 0)).normalized() if d.xy.length > 1e-4 else Vector((0, -1, 0))
            # Squash along the direction pointing out of the head (keeps the lock lying on it).
            n = out.dot(d)
            v.co -= out * (n - n * 1) * 0  # radial thickness kept
    return obj

def drape(az, el0, length, out=1.12, curl=0.0, width=0.05, sway=0.0, low=-0.2):
    """A lock from the scalp at (az, el0) that falls down `length` metres, hugging the head to elevation `low`, then hanging."""
    pts = [scalp(az, el0, 1.0)]
    for i in range(1, 5):
        t = i / 4
        el = el0 - (el0 - low) * min(1, t * 1.4)
        p = scalp(az + sway * t, el, out * (1 + 0.04 * t))
        if t > 0.6:
            p.z -= (t - 0.6) / 0.4 * max(0, length - 0.18)
        p += Vector((math.sin(az), -math.cos(az), 0)) * curl * t * t
        pts.append(p)
    return lock(pts, width)

def hairline(az):
    """Elevation of the hairline at azimuth az: high on the forehead, over the ears at the sides, low at the nape."""
    f = ((1 + math.cos(az)) / 2) ** 1.6
    return -0.62 + 0.92 * f

def cap():
    """The hair over the skull, built row by row up from a smooth hairline, so its edge has no steps."""
    bm = bmesh.new()
    seg, rings = 96, 28
    centre = HEAD_C + Vector((0, 0.01, 0.01))
    rows = []
    for i in range(rings):
        u = i / rings
        row = []
        for j in range(seg):
            az = j / seg * math.tau
            el0 = hairline(az)
            el = el0 + (math.pi / 2 - el0) * u
            r = R * (1.07 - 0.035 * (1 - u) ** 3)  # tucks in at the edge, full on top
            row.append(bm.verts.new(centre + Vector((math.sin(az) * math.cos(el), -math.cos(az) * math.cos(el), math.sin(el))) * r))
        rows.append(row)
    top = bm.verts.new(centre + Vector((0, 0, R * 1.07)))
    for i in range(rings - 1):
        for j in range(seg):
            k = (j + 1) % seg
            bm.faces.new((rows[i][j], rows[i + 1][j], rows[i + 1][k], rows[i][k]))
    for j in range(seg):
        bm.faces.new((rows[-1][j], top, rows[-1][(j + 1) % seg]))
    me = bpy.data.meshes.new('cap'); bm.to_mesh(me); bm.free()
    c = link(bpy.data.objects.new('cap', me))
    m = c.modifiers.new('thick', 'SOLIDIFY'); m.thickness = 0.02; m.offset = 1
    apply_mods(c)
    return c

def tie(at, toward, r=0.034):
    """A scrunchie round the root of a tail, facing along it. It takes the 'Tie' material (the hat colour)."""
    bpy.ops.mesh.primitive_torus_add(major_radius=r, minor_radius=max(0.016, r * 0.3), major_segments=24, minor_segments=10, location=at)
    t = bpy.context.active_object
    t.rotation_mode = 'QUATERNION'
    t.rotation_quaternion = Vector((0, 0, 1)).rotation_difference((toward - at).normalized())
    bpy.ops.object.transform_apply(rotation=True)
    smooth(t)
    t.data.materials.append(material('Tie'))
    return t

def bangs(n=7, length=0.17, spread=1.0, width=0.048):
    out = []
    for i in range(n):
        u = (i / (n - 1)) * 2 - 1
        az = u * 0.95 * spread
        el0 = 1.05 - 0.15 * abs(u)
        end_el = 0.16 - 0.06 * (i % 2) - 0.1 * abs(u) ** 2 + 0.05 * (1 - abs(u))
        pts = [scalp(az * 0.4, el0, 1.02), scalp(az * 0.75, (el0 + end_el) / 2 + 0.12, 1.14), scalp(az * 0.95, end_el + 0.12, 1.15), scalp(az * 1.02, end_el, 1.1)]
        out.append(lock(pts, width * (1.1 if i % 2 else 1)))
    return out

def sides(length, width=0.055, curl=0.0):
    return [drape(s * a, 0.55, length, curl=curl, width=width) for s in (1, -1) for a in (1.25, 1.6)]

def back(length, n=9, width=0.075, curl=0.0):
    return [drape(math.pi + (i - (n - 1) / 2) * (2.3 / n), 0.6, length, out=1.1, curl=curl, width=width, low=-0.78) for i in range(n)]

def spikes(n=8, h=0.12, width=0.06):
    out = []
    for i in range(n):
        az = i / n * math.tau + 0.2
        el = 0.75 + 0.15 * (i % 2)
        base = scalp(az, el, 0.98)
        d = (base - HEAD_C).normalized()
        tip = base + d * h + Vector((0, 0.03, 0.02))
        o = lock([base, base + d * h * 0.5, tip], width, taper=(1.0, 0.1))
        o.data.materials.append(material('Spikes'))  # drawn as hair; hidden under caps and beanies
        out.append(o)
    return out

def tail(start, end, width=0.07, bulge=0.06):
    mid = (start + end) / 2
    mid.x += math.copysign(bulge, start.x) if abs(start.x) > 0.01 else 0
    mid.y += bulge if abs(start.x) <= 0.01 else 0.02
    return lock([start, start + (mid - start) * 0.5 + Vector((0, 0, 0.02)), mid, end], width, taper=(0.8, 0.3))

def ball(center, r):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=40, ring_count=24, radius=r, location=center)
    o = bpy.context.active_object
    smooth(o)
    return o

# ---------------------------------------------------------------- hair shell
# Each style is one smooth shell over the head, cut along an edge that runs from the bangs round the
# sides to the nape (or hangs below the head for long hair). The edge is cut into pointed clumps, and
# each clump bulges a little, so the hair reads as anime locks with no gaps and one clean outline.

DMAX = math.pi / 2 + 0.95  # arc (in head radii) from the crown to the lowest point the shell follows the head

def _smooth(a, b, x):
    t = min(1.0, max(0.0, (x - a) / (b - a)))
    return t * t * (3 - 2 * t)

def _hash(i):
    return (math.sin(i * 12.9898 + 4.1) * 43758.5453) % 1.0

def shell(edge, teeth=18, amp=0.16, flare=0.0, puff=1.1, messy=0.0, part=0.0, alt=0.3, ridge=0.012, hang=DMAX):
    """edge(az) -> arc length from the crown, in head radii, where the clumps start (az 0 = front, + = left).
    teeth clumps round the head, each `amp` radii long; flare pushes the lower hair out (a bob's volume);
    messy varies clump lengths, alt makes every other clump shorter; part (radians) shifts the clumps
    so the bangs part off-centre; ridge is how much each clump bulges; below arc `hang` the hair falls
    straight down instead of following the head (long hair)."""
    seg, rows = 128, 22
    centre = HEAD_C + Vector((0, 0.012, 0.012))
    def tooth(az):
        x = (az + part) * teeth / math.tau + 0.5
        i = math.floor(x)
        f = x - i
        a = amp * (1 + messy * (_hash(i) - 0.5) * 1.6) * (1 - alt * (i % 2))
        return a * (1 - abs(f * 2 - 1)) ** 1.25, math.cos((f - 0.5) * math.tau)
    def point(az, d, u):
        _, bump = tooth(az)
        r = R * (puff + flare * _smooth(1.2, 2.3, min(d, hang)) + ridge * bump * u - 0.02 * _smooth(0.0, 0.25, u - 0.75))
        dd = min(d, hang)
        el = math.pi / 2 - dd
        dirv = Vector((math.sin(az) * math.cos(el), -math.cos(az) * math.cos(el), math.sin(el)))
        p = centre + dirv * r
        if d > hang:  # fall straight down, spreading a little
            out = Vector((math.sin(az), -math.cos(az), 0))
            p += Vector((0, 0, -(d - hang) * R)) + out * (d - hang) * R * 0.1
        return p
    bm = bmesh.new()
    grid = []
    for i in range(1, rows + 1):
        u = i / rows
        row = []
        for j in range(seg):
            az = j / seg * math.tau
            t, _ = tooth(az)
            row.append(bm.verts.new(point(az, u * (edge(az) + t), u)))
        grid.append(row)
    top = bm.verts.new(centre + Vector((0, 0, R * puff)))
    for j in range(seg):
        bm.faces.new((grid[0][(j + 1) % seg], grid[0][j], top))
    for i in range(rows - 1):
        for j in range(seg):
            k = (j + 1) % seg
            bm.faces.new((grid[i][j], grid[i][k], grid[i + 1][k], grid[i + 1][j]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    me = bpy.data.meshes.new('shell'); bm.to_mesh(me); bm.free()
    o = link(bpy.data.objects.new('shell', me))
    m = o.modifiers.new('thick', 'SOLIDIFY'); m.thickness = 0.016; m.offset = -1
    apply_mods(o)
    smooth(o)
    return o

def around(front, side, back, side_at=0.5):
    """An edge that is `front` at the forehead, `side` over the ears and `back` at the nape (head radii)."""
    def e(az):
        f = (1 + math.cos(az)) / 2  # 1 front, 0.5 side, 0 back
        if f >= side_at:
            return side + (front - side) * _smooth(side_at, 1.0, f) ** 0.6
        return back + (side - back) * _smooth(0.0, side_at, f)
    return e

def framed(front, rest, open_from=0.72):
    """Bangs at the front, `rest` everywhere else, with a quick step at the temples (bob, long hair)."""
    return lambda az: rest + (front - rest) * _smooth(open_from, 0.95, (1 + math.cos(az)) / 2)

FRONT = math.pi / 2 - 0.42  # where the bangs start, so their tips end just above the brows

STYLES = {
    'short': lambda: [shell(around(FRONT, 1.75, 2.2), teeth=20, amp=0.17)],
    'spiky': lambda: [shell(around(FRONT, 1.7, 2.1), teeth=14, amp=0.24, messy=0.5), *spikes(9, 0.15, 0.075)],
    'bob': lambda: [shell(framed(FRONT, 2.45), teeth=24, amp=0.16, flare=0.1, messy=0.3, ridge=0.02)],
    'long': lambda: [shell(framed(FRONT, math.pi / 2 + 0.3 + 2.4, 0.7), teeth=26, amp=0.25, flare=0.04, ridge=0.03, hang=math.pi / 2 + 0.3)],
    'twintails': lambda: [shell(around(FRONT, 1.75, 2.15), teeth=20, amp=0.16),
                          *[tail(scalp(s * 1.75, 0.35, 1.12), HEAD_C + Vector((s * 0.42, 0.08, -0.62)), 0.11) for s in (1, -1)],
                          *[tie(scalp(s * 1.75, 0.35, 1.12), scalp(s * 1.75, 0.35, 1.6), 0.075) for s in (1, -1)]],
    'ponytail': lambda: [shell(around(FRONT, 1.75, 2.1), teeth=20, amp=0.16),
                         tail(scalp(math.pi, 0.45, 1.12), HEAD_C + Vector((0, 0.36, -0.62)), 0.095), tie(scalp(math.pi, 0.45, 1.12), scalp(math.pi, 0.45, 1.6), 0.065)],
    'bun': lambda: [shell(around(FRONT, 1.75, 2.1), teeth=20, amp=0.15), ball(HEAD_C + Vector((0, 0.1, R * 1.08)), 0.13),
                    tie(HEAD_C + Vector((0, 0.08, R * 0.96)), HEAD_C + Vector((0, 0.2, R * 1.45)), 0.07)],
    'messy': lambda: [shell(around(FRONT + 0.08, 1.8, 2.25), teeth=17, amp=0.2, messy=0.6, part=0.25), *spikes(6, 0.08, 0.065)],
}

def bind_hair(obj, style):
    """Hair follows the head, except tails and long ends, which blend onto their swing bones toward the tips."""
    obj.parent = rig
    groups = {n: obj.vertex_groups.new(name=n) for n in ('head', 'tail.L', 'tail.R', 'tail.C', 'hair.back')}
    twin_z = _scalp(1.75, 0.35, 1.12)[2]
    pony_z = _scalp(math.pi, 0.45, 1.12)[2]
    long_z = HEAD_C.z - R * 0.3
    for v in obj.data.vertices:
        x, y, z = v.co
        swing, w = None, 0.0
        if style == 'twintails' and abs(x) > R * 0.75 and z < twin_z:
            swing, w = ('tail.L' if x > 0 else 'tail.R'), _smooth(0.0, 0.35, twin_z - z)
        elif style == 'ponytail' and y > R * 0.8 and z < pony_z:
            swing, w = 'tail.C', _smooth(0.0, 0.35, pony_z - z)
        elif style == 'long' and z < long_z:
            swing, w = 'hair.back', 0.9 * _smooth(0.0, R * 1.5, long_z - z)
        if swing and w > 0.001:
            groups[swing].add([v.index], w, 'REPLACE')
        groups['head'].add([v.index], 1.0 - w, 'REPLACE')
    obj.modifiers.new('rig', 'ARMATURE').object = rig

for name, build in STYLES.items():
    parts = build()
    for p in parts:
        if not p.data.materials:
            p.data.materials.append(material('Hair'))
    activate(parts[0])
    for p in parts:
        p.select_set(True)
    bpy.ops.object.join()
    hair = bpy.context.active_object
    hair.name = hair.data.name = f'Hair_{name}'
    smooth(hair)

    bind_hair(hair, name)

# ---------------------------------------------------------------- export

for o in scene.objects:
    o.select_set(True)
bpy.ops.export_scene.gltf(
    filepath=OUT, export_format='GLB', use_selection=False, export_yup=True,
    export_skins=True, export_animations=False, export_morph=False, export_materials='EXPORT',
    export_apply=False, export_normals=True, export_texcoords=False,
)
print('wrote', OUT, 'objects:', ', '.join(sorted(o.name for o in scene.objects)))
for o in sorted((o for o in scene.objects if o.type == 'MESH'), key=lambda o: -len(o.data.vertices)):
    print(f'  {o.name}: {len(o.data.vertices)} verts')
