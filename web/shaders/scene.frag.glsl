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

void main() {
    vec4 base = uBase * texture(uAlbedo, vUv);
    vec2 mr = uMetallicRoughness * texture(uMetalRough, vUv).bg;
    vec3 n = normalize(gl_FrontFacing ? vNormal : -vNormal);
    if (uHasNormal) n = mappedNormal(n);
    vec3 view = normalize(uEye - vPosition);
    vec3 sunDir = normalize(vec3(520, 860, 360));
    vec3 sun = linearColor(vec3(255, 225, 178)) * 2.15;
    vec3 hemi = mix(linearColor(vec3(166, 98, 58)), linearColor(vec3(130, 180, 223)), n.y * 0.5 + 0.5);
    vec3 cool = linearColor(vec3(137, 180, 220));
    float fill = max(dot(n, normalize(vec3(-540, 440, -480))), 0.0);
    float wrapped = dot(n, sunDir) * 0.5 + 0.5;
    vec3 ambient = hemi * (uBaked ? 0.28 : 0.82) + cool * fill * (uBaked ? 0.16 : 0.36);
    ambient += mix(vec3(0.0), vec3(0.46, 0.58, 0.78), clamp(uParams.w, 0.0, 1.0));
    if (uViewmodel) ambient += vec3(0.34, 0.32, 0.31);
    if (uBaked) {
        ambient += texture(uLightmap, vUv1).rgb * 1.95;
        ambient *= mix(1.0, texture(uAo, vUv1).r, 0.85);
    }
    vec3 diffuse = base.rgb * (ambient + sun * wrapped * wrapped) / 3.141593;
    vec3 reflection = mix(vec3(0.04), base.rgb, mr.x);
    float gloss = pow(max(dot(n, normalize(view + sunDir)), 0.0), mix(96.0, 5.0, mr.y));
    float rim = pow(1.0 - clamp(dot(n, view), 0.0, 1.0), 3.0);
    vec3 edge = mix(sun * 0.45, cool, clamp(uParams.w, 0.0, 1.0));
    vec3 light = diffuse * (1.0 - 0.65 * mr.x) + reflection * sun * gloss * (1.0 - mr.y * 0.85);
    light += edge * rim * (uBaked ? 0.05 : 0.42) + uEmissive;
    light += (uHeatTip ? vec3(1.0, 0.14, 0.012) : uEmissive) * uParams.y;
    light = mix(light, vec3(3.0, 2.0, 1.5), clamp(uParams.x, 0.0, 1.0));
    float fog = uViewmodel ? 0.0 : smoothstep(1450.0, 3850.0, distance(uEye, vPosition));
    fragColor = vec4(mix(srgb(aces(light)), vec3(217, 188, 150) / 255.0, fog), base.a * uParams.z);
}
