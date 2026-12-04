"""Rough motion blocking with Blender, headless.

    blender --background --factory-startup --python-exit-code 1 \
        --python scripts/studio-blocking.py -- BLOCKING.json OUTPUT_DIR

Reads a blocking spec (JSON, see skill studio-motion-blocking) and renders, with simple
primitives and the Workbench engine (no GPU needed):
  OUTPUT_DIR/blocking.mp4 (or a PNG sequence when this Blender cannot write video),
  OUTPUT_DIR/first.png and OUTPUT_DIR/last.png (frame references),
  OUTPUT_DIR/blocking.blend (to adjust by hand).
It only reads the JSON it is given and writes inside OUTPUT_DIR. It never downloads or
executes anything else. Managed by the animation-studio-setup scaffold.
"""

import json
import math
import os
import sys

import bpy  # noqa: E402  (only available inside Blender)


def args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    if len(argv) != 2:
        raise SystemExit("usage: blender --background --python studio-blocking.py -- BLOCKING.json OUTPUT_DIR")
    return argv[0], argv[1]


def clear():
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete()


def material(name, rgb):
    m = bpy.data.materials.new(name)
    m.diffuse_color = (rgb[0], rgb[1], rgb[2], 1.0)
    return m


def actor(spec):
    shape = spec.get("shape", "capsule")
    h = float(spec.get("height", 1.7))
    if shape == "cube":
        s = float(spec.get("size", 0.5))
        bpy.ops.mesh.primitive_cube_add(size=s, location=(0, 0, s / 2))
    elif shape == "sphere":
        s = float(spec.get("size", 0.5))
        bpy.ops.mesh.primitive_uv_sphere_add(radius=s / 2, location=(0, 0, s / 2))
    else:
        # A capsule-like figure: a cylinder body and a sphere head, joined.
        bpy.ops.mesh.primitive_cylinder_add(radius=h * 0.12, depth=h * 0.75, location=(0, 0, h * 0.375))
        body = bpy.context.object
        bpy.ops.mesh.primitive_uv_sphere_add(radius=h * 0.12, location=(0, 0, h * 0.88))
        head = bpy.context.object
        # A nose shows which way the figure faces (+Y).
        bpy.ops.mesh.primitive_cone_add(radius1=h * 0.03, depth=h * 0.08, location=(0, h * 0.13, h * 0.88), rotation=(-math.pi / 2, 0, 0))
        nose = bpy.context.object
        for o in (body, head, nose):
            o.select_set(True)
        bpy.context.view_layer.objects.active = body
        bpy.ops.object.join()
    obj = bpy.context.object
    obj.name = spec["name"]
    obj.data.materials.append(material(spec["name"], spec.get("color", [0.8, 0.5, 0.3])))
    return obj


def key(obj, frame, k):
    if "location" in k:
        obj.location = k["location"]
        obj.keyframe_insert("location", frame=frame)
    if "rotation_z_deg" in k:
        obj.rotation_euler = (0, 0, math.radians(float(k["rotation_z_deg"])))
        obj.keyframe_insert("rotation_euler", frame=frame)
    if "scale" in k:
        obj.scale = (k["scale"],) * 3 if isinstance(k["scale"], (int, float)) else k["scale"]
        obj.keyframe_insert("scale", frame=frame)


def configure_video(scene, out_dir):
    """Video output when this Blender supports it (5.x needs media_type before file_format)."""
    img = scene.render.image_settings
    try:
        if hasattr(img, "media_type"):
            img.media_type = "VIDEO"
        img.file_format = "FFMPEG"
        scene.render.ffmpeg.format = "MPEG4"
        scene.render.ffmpeg.codec = "H264"
        scene.render.filepath = os.path.join(out_dir, "blocking.mp4")
        return "video"
    except (TypeError, AttributeError):
        if hasattr(img, "media_type"):
            img.media_type = "IMAGE"
        img.file_format = "PNG"
        scene.render.filepath = os.path.join(out_dir, "frames", "frame-")
        return "png"


def still(scene, frame, path):
    img = scene.render.image_settings
    saved = (getattr(img, "media_type", None), img.file_format, scene.render.filepath)
    if hasattr(img, "media_type"):
        img.media_type = "IMAGE"
    img.file_format = "PNG"
    scene.frame_set(frame)
    scene.render.filepath = path
    bpy.ops.render.render(write_still=True)
    if saved[0] is not None:
        img.media_type = saved[0]
    img.file_format = saved[1]
    scene.render.filepath = saved[2]


def main():
    spec_path, out_dir = args()
    with open(spec_path, encoding="utf-8") as f:
        spec = json.load(f)
    os.makedirs(out_dir, exist_ok=True)
    clear()
    scene = bpy.context.scene
    fps = int(spec.get("fps", 24))
    frames = max(1, round(float(spec["duration_s"]) * fps))
    scene.render.fps = fps
    scene.frame_start = 1
    scene.frame_end = frames
    w, h = spec.get("resolution", [960, 540])
    scene.render.resolution_x, scene.render.resolution_y = int(w), int(h)
    scene.render.resolution_percentage = 100
    scene.render.engine = "BLENDER_WORKBENCH"
    scene.display.shading.color_type = "MATERIAL"

    if spec.get("ground", True):
        bpy.ops.mesh.primitive_plane_add(size=40, location=(0, 0, 0))
        bpy.context.object.name = "ground"
        bpy.context.object.data.materials.append(material("ground", [0.35, 0.35, 0.35]))

    for a in spec.get("actors", []) + spec.get("props", []):
        obj = actor(a)
        for k in a.get("keys", []):
            key(obj, 1 + round(float(k["t"]) * fps), k)

    cam_spec = spec.get("camera", {})
    bpy.ops.object.camera_add(location=cam_spec.get("location", [0, -8, 1.6]))
    cam = bpy.context.object
    cam.data.lens = float(cam_spec.get("lens_mm", 35))
    scene.camera = cam
    bpy.ops.object.empty_add(location=cam_spec.get("look_at", [0, 0, 1.2]))
    target = bpy.context.object
    target.name = "camera_target"
    track = cam.constraints.new("TRACK_TO")
    track.target = target
    track.track_axis = "TRACK_NEGATIVE_Z"
    track.up_axis = "UP_Y"
    for k in cam_spec.get("keys", []):
        frame = 1 + round(float(k["t"]) * fps)
        if "location" in k:
            cam.location = k["location"]
            cam.keyframe_insert("location", frame=frame)
        if "look_at" in k:
            target.location = k["look_at"]
            target.keyframe_insert("location", frame=frame)

    bpy.ops.object.light_add(type="SUN", location=(4, -4, 8))

    still(scene, 1, os.path.join(out_dir, "first.png"))
    still(scene, frames, os.path.join(out_dir, "last.png"))
    mode = configure_video(scene, out_dir)
    bpy.ops.render.render(animation=True)
    bpy.ops.wm.save_as_mainfile(filepath=os.path.join(out_dir, "blocking.blend"))
    print(json.dumps({"output": "blocking.mp4" if mode == "video" else "frames/", "frames": frames, "fps": fps}))


main()
