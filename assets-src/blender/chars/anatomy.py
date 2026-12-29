import numpy as np

from tailor import X, Y, Z, frame, length, turn, unit

SIDES = ((1, "L"), (-1, "R"))
SOLDIER = "rocket_trooper"
PYRO = "pyro"
DEMO = "demoman"
HEIGHTS = {SOLDIER: 79, PYRO: 77, DEMO: 80}
GEAR = {
    SOLDIER: [("coat_back_L", "pelvis", (4, 42, -4)), ("coat_back_R", "pelvis", (-4, 42, -4)),
              ("satchel_R", "pelvis", (-8.5, 43.5, 0))],
    PYRO: [("hose_belt", "chest", (7, 55, -8.7)), ("apron", "pelvis", (0, 42.4, 5))],
    DEMO: [("bandolier_L", "chest", (7.1, 60, 4.8)), ("apron", "pelvis", (0, 42, 4.4)),
           ("satchel_R", "pelvis", (-8.8, 43.2, -1.4))],
}


def bend_at(a, b, first, second, pole):
    direction = unit(b - a)
    span = length(b - a)
    reach = (first * first - second * second + span * span) / (2 * span)
    perpendicular = unit(pole - direction * (direction @ pole))
    if not abs(first - second) < span < first + second:
        raise ValueError((span, first, second, a, b))
    return a + direction * reach + perpendicular * np.sqrt(first * first - reach * reach)


class Pattern:
    def __init__(self, name):
        self.name = name
        self.soldier, self.pyro, self.demo = name == SOLDIER, name == PYRO, name == DEMO
        self.height = HEIGHTS[name]
        self.pelvis = Y * self.select(39.8, 39.2, 40.25)
        self.hip_radius = self.select(4.32, 4.15, 4.46)
        self.hip = self.pelvis[1]
        self.shoulder_height = self.select(60.5, 58.85, 61.2)
        self.torso = turn(Y, self.select(-14, -15, -31))
        self.head = np.array([0, self.select(65.3, 64.1, 65.8), self.select(2.0, 2.3, 2.25)])
        self.trigger = np.array(self.select((-8.58, 60.73, 11.21), (-5.32, 42.1, 10.32), (-8.34, 57.85, 13.62)))
        self.grip = self.trigger + self.select((0, 0, 10.84), (0, 13.1, 15.7), (0, 0, 18.65))
        self.weapon_axis = np.array([[-1, 0, 0], [0, 0, 1], [0, 1, 0]]) if self.pyro else turn(X, -90)
        self.joints = {}
        self.wrists = {}
        self.rig()

    def select(self, soldier, pyro, demo):
        return soldier if self.soldier else pyro if self.pyro else demo

    def add(self, key, parent, pivot, tip=None, basis=None):
        pivot = np.array(pivot, float)
        if basis is None:
            basis = frame(tip - pivot)
        self.joints[key] = parent, pivot, basis, length(tip - pivot) if tip is not None else 1.8

    def joint(self, key):
        return self.joints[key][1]

    def foot_basis(self, side):
        return turn(Y, side * (7 if side > 0 else 17))

    def ankle(self, side):
        return np.array([side * self.select(7.4, 7.1, 7.65), 3.55, side * self.select(3.3, 2.75, 3.75) - 0.65])

    def hand_basis(self, side):
        if side < 0:
            return turn(X, self.select(11, 16, 16))
        if self.pyro:
            return np.array([[0, 0, -1], [1, 0, 0], [0, -1, 0]])
        return turn(X, 17 if self.soldier else 3) @ turn(Y, -17 if self.soldier else -36)

    def rig(self):
        spine = self.pelvis + [0, 4.7, 0]
        chest = self.pelvis + [0, 11, 0.15]
        neck = np.array([0, self.shoulder_height + 1.75, 1.1])
        self.add("pelvis", None, self.pelvis, spine)
        self.add("spine", "pelvis", spine, chest)
        self.add("chest", "spine", chest, neck)
        self.add("neck", "chest", neck, self.head)
        self.add("head", "neck", self.head, self.head + 8 * Y)
        for side, suffix in SIDES:
            hip = self.pelvis + X * self.hip_radius * side + Z * 0.7 * side
            ankle = self.ankle(side)
            knee = hip * 0.48 + ankle * 0.52 + [1.05 * side, 0, 3.25]
            toe = ankle + self.foot_basis(side) @ [0, -2.78, 3.78]
            self.add("thigh_" + suffix, "pelvis", hip, knee)
            self.add("shin_" + suffix, "thigh_" + suffix, knee, ankle)
            self.add("shin_bend_" + suffix, "thigh_" + suffix, knee, ankle)
            self.add("foot_" + suffix, "shin_" + suffix, ankle, toe)
            self.add("toe_" + suffix, "foot_" + suffix, toe, toe + self.foot_basis(side) @ [0, 0, 4.25])
            clav = neck + [side * 2.2, -1.2, 0.2]
            shoulder = self.torso @ [side * self.select(10.65, 10.9, 11.2), self.shoulder_height, 0.1]
            shoulder += [0, 0, self.select(1.75, 1.7, 2.5) + (1.25 if side > 0 else 0)]
            grip = self.grip if side > 0 else self.trigger
            hand = self.hand_basis(side)
            wrist = grip + hand @ [side * 2.06, -0.59, -3.17]
            self.wrists[suffix] = wrist
            pole = np.array([side * (1.53 if side > 0 else 0.53), -1, -0.2])
            if side > 0 and self.pyro:
                pole = np.array([1.15, -0.73, 0.0])
            elbow = bend_at(shoulder, wrist, self.select(13.45, 13.3, 14.76), self.select(11.7, 11.9, 13.26), pole)
            self.add("clavicle_" + suffix, "chest", clav, shoulder)
            self.add("upper_arm_" + suffix, "clavicle_" + suffix, shoulder, elbow)
            self.add("forearm_" + suffix, "upper_arm_" + suffix, elbow, wrist)
            self.add("forearm_twist_" + suffix, "forearm_" + suffix, elbow * 0.55 + wrist * 0.45, wrist)
            self.add("hand_" + suffix, "forearm_" + suffix, grip, basis=hand)
        self.add("weapon_R", "hand_R", self.trigger, basis=self.weapon_axis)
        self.add("prop.grip", "weapon_R", self.grip, basis=self.hand_basis(1))
        for node, parent, pivot in GEAR[self.name]:
            self.add(node, parent, pivot, np.array(pivot) - [0, 2.8, 0])
