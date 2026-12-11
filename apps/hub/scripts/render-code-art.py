"""Renders the Code app's clay picture: the Chat tab glyph's own bubble (apps/app/src/design/glyphs/sylo-nav.ts, `chat`) inflated like the rest of the clay set, with a cream
chevron and a peach cursor raised on it in the place of the chat's dots. The glyph's outlines are the SVGs in apps/hub/art/code-src/ (the bubble, and the prompt as outlines).

    /Applications/Blender.app/Contents/MacOS/Blender -b -P apps/hub/scripts/render-code-art.py -- /path/to/render.png     (1024 px square, transparent)

`apps/hub/art/clay-code.webp` is that render; `pictures.py` builds the entry's picture and story card from it. Blender 5, Cycles, no external assets: the same file comes out each time.
"""
import bpy, math, os, sys, mathutils
out=sys.argv[sys.argv.index('--')+1]
SRC=os.path.join(os.path.dirname(os.path.abspath(__file__)),'..','art','code-src')
bpy.ops.wm.read_factory_settings(use_empty=True)
sc=bpy.context.scene
def load(name):
    before=set(bpy.data.objects)
    bpy.ops.import_curve.svg(filepath=os.path.join(SRC, f"{name}.svg"))
    new=[o for o in bpy.data.objects if o not in before]
    return new
def merge(objs):
    bpy.ops.object.select_all(action='DESELECT')
    for o in objs: o.select_set(True)
    bpy.context.view_layer.objects.active=objs[0]
    bpy.ops.object.join() if len(objs)>1 else None
    return bpy.context.view_layer.objects.active
body=merge(load('body')); chev=merge(load('chev')); und=merge(load('und'))
S=0.01  # import is in 0.01 units per px? normalise below
def prep(o,ext,bev,z,off=0):
    c=o.data
    c.dimensions='2D'; c.fill_mode='BOTH'
    c.extrude=ext/k; c.bevel_depth=bev/k; c.offset=-off/k; c.bevel_resolution=16; c.resolution_u=24
    c.use_fill_caps=True
    o.location.z=z
    return o
# svg units: check bbox
bpy.context.view_layer.update()
k=1.0/ body.dimensions.x*21.5   # body ~21.5 wide in glyph units -> normalise to 21.5 units
for o in (body,chev,und):
    o.scale=(o.scale[0]*k,o.scale[1]*k,o.scale[2]*k)
bpy.context.view_layer.update()
# after scaling, 1 unit = glyph unit. curve y is flipped on import; fine.
prep(body,1.0,0.9,0,0.9)
prep(chev,0.15,0.45,0.5+1.5,0.35)
prep(und,0.15,0.45,0.5+1.5,0.35)
# centre the group on the body bbox
cx=sum(v[0] for v in [body.matrix_world @ mathutils.Vector(c) for c in body.bound_box])/8
cy=sum(v[1] for v in [body.matrix_world @ mathutils.Vector(c) for c in body.bound_box])/8
root=bpy.data.objects.new("root",None); sc.collection.objects.link(root)
for o in (body,chev,und):
    o.parent=root; o.location.x-=cx; o.location.y-=cy
root.rotation_euler=(math.radians(-8),math.radians(-16),math.radians(0))
# materials
def clay(name,c1,c2,rough=0.5):
    m=bpy.data.materials.new(name); m.use_nodes=True
    n=m.node_tree.nodes; l=m.node_tree.links
    bs=n["Principled BSDF"]; bs.inputs["Roughness"].default_value=rough
    for k_,v in (("Subsurface Weight",0.15),("Sheen Weight",0.4),("Specular IOR Level",0.35)):
        if k_ in bs.inputs: bs.inputs[k_].default_value=v
    tc=n.new("ShaderNodeNewGeometry"); sep=n.new("ShaderNodeSeparateXYZ"); mapn=n.new("ShaderNodeMath"); mapn.operation='SUBTRACT'; mapn.use_clamp=False
    ramp=n.new("ShaderNodeValToRGB")
    l.new(tc.outputs["Position"],sep.inputs[0])
    l.new(sep.outputs[0],mapn.inputs[0]); l.new(sep.outputs[1],mapn.inputs[1])
    nm=n.new("ShaderNodeMapRange"); nm.inputs[1].default_value=-17; nm.inputs[2].default_value=17
    l.new(mapn.outputs[0],nm.inputs[0]); l.new(nm.outputs[0],ramp.inputs[0])
    ramp.color_ramp.elements[0].color=c1; ramp.color_ramp.elements[1].color=c2
    l.new(ramp.outputs[0],bs.inputs["Base Color"])
    return m
body.data.materials.clear(); chev.data.materials.clear(); und.data.materials.clear()
body.data.materials.append(clay("body",(0.45,0.72,0.98,1),(0.93,0.62,0.9,1),0.5))
cream=clay("cream",(1.0,0.97,0.9,1),(1.0,0.90,0.80,1),0.45)
peach=clay("peach",(1.0,0.78,0.65,1),(0.97,0.62,0.55,1),0.45)
chev.data.materials.append(cream); und.data.materials.append(peach)
# camera
cam=bpy.data.cameras.new("c"); cam.type='ORTHO'; cam.ortho_scale=27
co=bpy.data.objects.new("c",cam); sc.collection.objects.link(co); co.location=(0,0,40); sc.camera=co
# lights
def area(loc,energy,size,color=(1,1,1)):
    d=bpy.data.lights.new("a","AREA"); d.energy=energy; d.size=size; d.color=color
    o=bpy.data.objects.new("a",d); sc.collection.objects.link(o); o.location=loc
    o.rotation_euler=(mathutils.Vector((0,0,0))-mathutils.Vector(loc)).to_track_quat('-Z','Y').to_euler()
area((-18,18,30),4200,18,(1,0.97,0.95)); area((20,-6,22),1300,20,(0.85,0.88,1)); area((0,-20,14),700,16,(1,0.9,0.9))
w=bpy.data.worlds.new("w"); w.use_nodes=True; sc.world=w
w.node_tree.nodes["Background"].inputs[0].default_value=(0.9,0.88,0.97,1); w.node_tree.nodes["Background"].inputs[1].default_value=0.7
sc.render.engine='CYCLES'; sc.cycles.samples=int(__import__('os').environ.get('SAMP','160')); sc.cycles.use_denoising=True
sc.render.film_transparent=True
sc.render.resolution_x=1024; sc.render.resolution_y=1024
sc.render.image_settings.file_format='PNG'; sc.render.image_settings.color_mode='RGBA'
sc.view_settings.view_transform='Standard'
sc.render.filepath=out
bpy.ops.render.render(write_still=True)
