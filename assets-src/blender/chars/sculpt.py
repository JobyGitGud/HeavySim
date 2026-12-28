import faces
import headgear


def build(t, a, stage="full"):
    if a.pyro:
        headgear.mask(t, a)
    else:
        faces.face(t, a)
        if a.soldier:
            headgear.helmet(t, a)
        else:
            headgear.beanie(t, a)
    print("Head", t.triangles, "tris", flush=True)
    if stage == "head":
        return
    import uniform
    uniform.lower(t, a)
    print("Legs included", t.triangles, "tris", flush=True)
    jacket = uniform.Jacket(a)
    jacket.make(t)
    print("Jacket included", t.triangles, "tris", flush=True)
    import arms
    arms.make(t, a)
    print("Arms included", t.triangles, "tris", flush=True)
    import gear
    gear.belt(t, a)
    if a.soldier:
        gear.soldier(t, a, jacket)
    elif a.demo:
        gear.demolition(t, a, jacket)
    else:
        gear.fireproof(t, a, jacket)
    print("Gear included", t.triangles, "tris", flush=True)
