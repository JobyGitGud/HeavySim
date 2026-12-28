#version 300 es
precision highp float;
in vec3 vPosition;
in vec3 vNormal;
in vec2 vUv;
in vec2 vUv1;
uniform sampler2D uAlbedo;
uniform sampler2D uNormal;
uniform sampler2D uMetalRough;
uniform sampler2D uLightmap;
uniform sampler2D uAo;
uniform bool uHasNormal;
uniform bool uBaked;
uniform bool uHeatTip;
uniform bool uViewmodel;
uniform vec3 uEye;
uniform vec4 uBase;
uniform vec3 uEmissive;
uniform vec2 uMetallicRoughness;
uniform vec4 uParams;
out vec4 fragColor;

vec3 linearColor(vec3 rgb) {
    return pow(rgb / 255.0, vec3(2.2));
}

vec3 mappedNormal(vec3 n) {
    vec3 dx = dFdx(vPosition);
    vec3 dy = dFdy(vPosition);
    vec2 du = dFdx(vUv);
    vec2 dv = dFdy(vUv);
    vec3 x = cross(dy, n);
    vec3 y = cross(n, dx);
    vec3 t = x * du.x + y * dv.x;
    vec3 b = x * du.y + y * dv.y;
    float scale = inversesqrt(max(max(dot(t, t), dot(b, b)), 1e-12));
    vec3 map = texture(uNormal, vUv).xyz * 2.0 - 1.0;
    return normalize(mat3(t * scale, b * scale, n) * map);
}

vec3 aces(vec3 x) {
    return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

vec3 srgb(vec3 x) {
    return mix(12.92 * x, 1.055 * pow(x, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, x));
}

float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
}

float valueNoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

vec3 arenaSurfaceDetail(vec3 color, vec3 pos, vec3 n) {
    vec2 wallUv = abs(n.x) > abs(n.z) ? pos.zy : pos.xy;
    vec2 surfUv = abs(n.y) > 0.65 ? pos.xz : wallUv;
    float grain = valueNoise(surfUv * 0.045) * 0.60 + valueNoise(surfUv * 0.18) * 0.40;
    float macroVar = valueNoise(surfUv * 0.012);
    float seam = 1.0 - 0.10 * smoothstep(0.95, 1.0, max(abs(sin(surfUv.x * 0.049)), abs(sin(surfUv.y * 0.049))));
    float ribs = 0.89 + 0.11 * sin(surfUv.x * 0.55);
    float isMetalWall = step(0.15, abs(n.x) + abs(n.z)) * step(0.35, color.r - color.b + color.b * 0.25);
    float detail = mix(0.86 + 0.18 * grain + 0.08 * macroVar, ribs * (0.92 + 0.12 * grain), isMetalWall);
    return color * detail * seam;
}

void main() {
    vec4 base = uBase * texture(uAlbedo, vUv);
    vec2 mr = uMetallicRoughness * texture(uMetalRough, vUv).bg;
    vec3 n = normalize(gl_FrontFacing ? vNormal : -vNormal);
    if (uHasNormal) n = mappedNormal(n);
    if (uBaked) base.rgb = arenaSurfaceDetail(base.rgb, vPosition, n);
    vec3 view = normalize(uEye - vPosition);
    vec3 sunDir = normalize(vec3(520, 860, 360));
    vec3 sun = linearColor(vec3(255, 222, 170)) * 2.45;
    vec3 hemi = mix(linearColor(vec3(154, 88, 52)), linearColor(vec3(124, 172, 218)), n.y * 0.5 + 0.5);
    vec3 cool = linearColor(vec3(137, 180, 220));
    float fill = max(dot(n, normalize(vec3(-540, 440, -480))), 0.0);
    float wrapped = dot(n, sunDir) * 0.5 + 0.5;
    vec3 ambient = hemi * (uBaked ? 0.22 : 0.78) + cool * fill * (uBaked ? 0.14 : 0.30);
    ambient += mix(vec3(0.0), vec3(0.32, 0.42, 0.58), clamp(uParams.w, 0.0, 1.0));
    if (uViewmodel) ambient += vec3(0.34, 0.32, 0.31);
    if (uBaked) {
        ambient += texture(uLightmap, vUv1).rgb * 1.95;
        ambient *= mix(1.0, texture(uAo, vUv1).r, 0.90);
    }
    vec3 diffuse = base.rgb * (ambient + sun * wrapped * wrapped) / 3.141593;
    vec3 reflection = mix(vec3(0.04), base.rgb, mr.x);
    float gloss = pow(max(dot(n, normalize(view + sunDir)), 0.0), mix(96.0, 5.0, mr.y));
    float rim = pow(1.0 - clamp(dot(n, view), 0.0, 1.0), 3.6);
    vec3 edge = mix(sun * 0.35, linearColor(vec3(165, 198, 228)) * 0.55, clamp(uParams.w, 0.0, 1.0));
    vec3 light = diffuse * (1.0 - 0.65 * mr.x) + reflection * sun * gloss * (1.0 - mr.y * 0.85);
    light += edge * rim * (uBaked ? 0.04 : 0.14) + uEmissive;
    light += (uHeatTip ? vec3(1.0, 0.14, 0.012) : uEmissive) * uParams.y;
    light = mix(light, vec3(3.0, 2.0, 1.5), clamp(uParams.x, 0.0, 1.0));
    float fog = uViewmodel ? 0.0 : smoothstep(1450.0, 3850.0, distance(uEye, vPosition));
    fragColor = vec4(mix(srgb(aces(light)), vec3(217, 188, 150) / 255.0, fog), base.a * uParams.z);
}
