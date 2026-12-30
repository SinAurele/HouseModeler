"""Pilote le téléphone virtuel : lit les consignes « DRIVE x y z cap inclinaison durée » dans logcat et les exécute par gRPC."""
import math, re, subprocess, sys, tempfile, time, os
from grpc_tools import protoc
import grpc, grpc_tools

home, out = os.environ["ANDROID_HOME"], tempfile.mkdtemp()
lib = f"{home}/emulator/lib"
assert protoc.main(["", f"-I{lib}", f"-I{os.path.dirname(grpc_tools.__file__)}/_proto", f"--python_out={out}", f"--grpc_python_out={out}", f"{lib}/emulator_controller.proto"]) == 0
sys.path.insert(0, out)
import emulator_controller_pb2 as pb, emulator_controller_pb2_grpc as rpc
emu = rpc.EmulatorControllerStub(grpc.insecure_channel("localhost:8556"))

def euler(yaw, pitch):
    """Cap puis inclinaison -> angles X, Y, Z de l'émulateur (matrice Rx·Ry·Rz)."""
    y, p = math.radians(yaw), math.radians(pitch)
    m = [[math.cos(y), math.sin(y) * math.sin(p), math.sin(y) * math.cos(p)], [0, math.cos(p), -math.sin(p)], [-math.sin(y), math.cos(y) * math.sin(p), math.cos(y) * math.cos(p)]]
    return [math.degrees(v) for v in (math.atan2(-m[1][2], m[2][2]), math.asin(max(-1, min(1, m[0][2]))), math.atan2(-m[0][1], m[0][0]))]

def put(kind, v):
    emu.setPhysicalModel(pb.PhysicalModelValue(target=kind, value=pb.ParameterValue(data=v)))

def read(kind):
    return list(emu.getPhysicalModel(pb.PhysicalModelValue(target=kind)).value.data)

print("position initiale", read(pb.PhysicalModelValue.POSITION), "rotation", read(pb.PhysicalModelValue.ROTATION), flush=True)
start = read(pb.PhysicalModelValue.POSITION)
cur = [0, 0, 0, 0, 0]
log = subprocess.Popen(["adb", "logcat", "-s", "DRIVE:I"], stdout=subprocess.PIPE, text=True)
for line in log.stdout:
    m = re.search(r"DRIVE\s*:\s*GO (.*)", line)
    if not m:
        continue
    *goal, seconds = map(float, m.group(1).split())
    n = max(1, int(seconds * 20)); a = cur
    for i in range(1, n + 1):
        t = 0.5 - 0.5 * math.cos(math.pi * i / n)
        c = [a[k] + (goal[k] - a[k]) * t for k in range(5)]
        put(pb.PhysicalModelValue.POSITION, [start[k] + c[k] for k in range(3)])
        put(pb.PhysicalModelValue.ROTATION, euler(c[3], c[4]))
        time.sleep(0.05)
    cur = goal
    print("fait", goal, "réel", [round(v, 3) for v in read(pb.PhysicalModelValue.POSITION)], [round(v, 1) for v in read(pb.PhysicalModelValue.ROTATION)], flush=True)
