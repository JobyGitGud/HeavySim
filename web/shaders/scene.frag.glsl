#version 300 es
precision highp float;
in float vTip;
in vec3 vPosition;
in vec3 vNormal;
in vec2 vUv;
in vec2 vUv1;
uniform sampler2D uAlbedo;
uniform sampler2D uNormal;
uniform sampler2D uMetalRough;
uniform sampler2D uLightmap;
uniform sampler2D uAo;
uniform highp sampler2DShadow uShadowMap;
uniform mat4 uLightViewProj;
uniform bool uShadowsEnabled;
uniform bool uHasOrmAo;
uniform float uMuzzleFlash;
uniform float uFireHeat;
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
    if (uParams.w > 0.5 && uHasOrmAo) map.y = -map.y;
    return normalize(mat3(t * scale, b * scale, n) * map);
}

vec3 aces(vec3 x) {
    return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

vec3 srgb(vec3 x) {
    return mix(12.92 * x, 1.055 * pow(x, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, x));
}

const float PI = 3.14159265;
const vec3 SUN = normalize(vec3(520, 860, 360));
const vec2 POISSON[9] = vec2[9](
    vec2(0.0), vec2(-0.21, 0.39), vec2(0.46, 0.18), vec2(0.13, -0.51),
    vec2(-0.52, -0.25), vec2(-0.89, 0.34), vec2(0.28, 0.91),
    vec2(0.87, -0.39), vec2(-0.42, -0.88)
);

float sunVisibility(vec3 n) {
    if (!uShadowsEnabled || uViewmodel || any(greaterThan(uEmissive, vec3(0.0)))) return 1.0;
    vec3 coord = (uLightViewProj * vec4(vPosition + n * 2.2, 1.0)).xyz * 0.5 + 0.5;
    vec3 border = min(coord, 1.0 - coord);
    float edge = min(min(border.x, border.y), border.z);
    if (edge <= 0.0) return 1.0;
    float angle = 2.0 * PI * fract(52.982 * fract(dot(gl_FragCoord.xy, vec2(0.06711, 0.00584))));
    vec2 cs = vec2(cos(angle), sin(angle));
    mat2 kernel = mat2(cs, -cs.y, cs.x) * (1.65 / float(textureSize(uShadowMap, 0).x));
    float visible = 0.0;
    for (int i = 0; i < 9; i++) {
        visible += texture(uShadowMap, vec3(coord.xy + kernel * POISSON[i], coord.z));
    }
    return mix(1.0, visible / 9.0, smoothstep(0.0, 0.04, edge));
}

struct Surface {
    vec3 n;
    vec3 v;
    vec3 diffuse;
    vec3 f0;
    float roughness;
    float nv;
};

vec3 fresnel(vec3 f0, float cosine) {
    return f0 + (1.0 - f0) * pow(1.0 - clamp(cosine, 0.0, 1.0), 5.0);
}

float smithSchlick(float cosine, float k) {
    return cosine / (cosine * (1.0 - k) + k);
}

vec3 directLight(Surface s, vec3 l, vec3 radiance, float wrap) {
    float nl = dot(s.n, l);
    float wrapped = max((nl + wrap) / (1.0 + wrap), 0.0);
    if (wrapped <= 0.0) return vec3(0.0);
    vec3 h = normalize(l + s.v);
    float nh = clamp(dot(s.n, h), 0.0, 1.0);
    float alpha = s.roughness * s.roughness;
    float a2 = alpha * alpha;
    float d = nh * nh * (a2 - 1.0) + 1.0;
    float D = a2 / (PI * d * d);
    float k = (s.roughness + 1.0) * (s.roughness + 1.0) * 0.125;
    nl = max(nl, 0.0);
    float G = smithSchlick(s.nv, k) * smithSchlick(nl, k);
    vec3 F = fresnel(s.f0, dot(s.v, h));
    vec3 specular = D * G * F / max(4.0 * s.nv * nl, 0.0001);
    return radiance * ((1.0 - F) * s.diffuse * wrapped + specular * nl);
}

vec3 desertReflection(vec3 r, float roughness, float sunAccess) {
    float blur = roughness * roughness;
    vec3 sky = mix(vec3(228, 192, 147), vec3(156, 99, 64), smoothstep(0.0, 0.25, -r.y));
    sky = mix(sky, vec3(140, 180, 207), smoothstep(0.0, 0.24, r.y));
    sky = mix(sky, vec3(62, 114, 166), smoothstep(0.18, 0.85, r.y));
    vec3 env = mix(linearColor(sky), vec3(0.33, 0.30, 0.29), blur);
    float sharpness = 1.0 - roughness;
    float sun = pow(max(dot(r, SUN), 0.0), 4.0 + 640.0 * sharpness * sharpness);
    return env + linearColor(vec3(255, 240, 200)) * (6.0 * sun * sharpness * sharpness * sunAccess);
}

vec2 environmentBrdf(float nv, float roughness) {
    vec4 r = roughness * vec4(-1.0, -0.0275, -0.572, 0.022) + vec4(1.0, 0.0425, 1.04, -0.04);
    float a = min(r.x * r.x, exp2(-9.28 * nv)) * r.x + r.y;
    return vec2(-1.04, 1.04) * a + r.zw;
}

vec3 indirectLight(Surface s, float ao, float sunAccess) {
    vec3 hemi = mix(linearColor(vec3(170, 102, 60)), linearColor(vec3(142, 187, 232)), s.n.y * 0.5 + 0.5);
    vec3 irradiance = hemi * (uBaked ? 0.66 : 1.45);
    if (uBaked) {
        irradiance += texture(uLightmap, vUv1).rgb * 1.95;
        ao *= mix(1.0, texture(uAo, vUv1).r, 0.90);
    }
    vec2 brdf = environmentBrdf(s.nv, s.roughness);
    vec3 specular = max(s.f0 * brdf.x + brdf.y, vec3(0.0));
    vec3 reflected = reflect(-s.v, s.n);
    vec3 env = desertReflection(reflected, s.roughness, sunAccess);
    if (uParams.w > 0.5) {
        float sky = smoothstep(-0.2, 0.85, reflected.y);
        env += mix(vec3(0.16, 0.12, 0.09), vec3(0.25, 0.34, 0.42), sky) * (1.0 - 0.55 * s.roughness);
    }
    return ao * (irradiance * s.diffuse * (1.0 - specular) + env * specular);
}

vec3 lamp(Surface s, vec3 position) {
    vec3 delta = position - vPosition;
    float d2 = dot(delta, delta);
    float range = d2 / (390.0 * 390.0);
    if (range >= 1.0 || delta.y <= 0.0) return vec3(0.0);
    float fade = 1.0 - range * range;
    float power = 59000.0 * fade * fade * smoothstep(0.0, 36.0, delta.y) / (d2 + 4900.0);
    return directLight(s, normalize(delta), vec3(1.0, 0.76, 0.44) * power, 0.0);
}

vec3 worldLight(Surface s, float rim, float visibility) {
    bool team = uParams.w > 0.5;
    vec3 light = vec3(0.0);
    if (visibility > 0.0) {
        vec3 sun = linearColor(vec3(255, 224, 181)) * (3.05 * visibility);
        light = directLight(s, SUN, sun, team ? 0.10 : 0.0);
    }
    float side = vPosition.x < 0.0 ? -560.0 : 560.0;
    light += lamp(s, vec3(side, 260, -440));
    light += lamp(s, vec3(side, 260, 0));
    light += lamp(s, vec3(side, 260, 440));
    float end = vPosition.z < 0.0 ? -620.0 : 620.0;
    light += lamp(s, vec3(-300, 260, end));
    light += lamp(s, vec3(300, 260, end));
    if (team) {
        float sky = smoothstep(-0.62, 0.82, s.n.y);
        float back = 0.5 - 0.5 * dot(s.n, SUN);
        vec3 fill = mix(vec3(0.49, 0.32, 0.20), vec3(0.23, 0.38, 0.61), sky);
        light += s.diffuse * fill * (0.68 + 0.61 * back);
        vec3 edge = mix(vec3(0.105, 0.072, 0.046), vec3(0.125, 0.215, 0.34), sky);
        light += edge * rim * (0.52 + 0.48 * sky) * (0.72 + 0.28 * visibility * smoothstep(-0.10, 0.3, dot(s.n, SUN)));
    }
    return light;
}

vec3 studioLight(Surface s, float rim) {
    vec3 light = directLight(s, normalize(vec3(-0.6, 0.85, 0.4)), vec3(3.4, 2.8, 2.1), 0.0);
    light += directLight(s, normalize(vec3(0.9, 0.2, -0.5)), vec3(0.82, 1.35, 2.1), 0.0);
    light += vec3(0.16, 0.22, 0.31) * rim;
    vec3 muzzle = vec3(0.10, -0.18, -1.25) - vPosition;
    float power = (1.15 * uMuzzleFlash + 0.08 * uFireHeat) / (0.28 + dot(muzzle, muzzle));
    vec3 flash = vec3(1.0, 0.42, 0.06) * power;
    vec3 bounce = 0.045 * s.f0 + vec3(0.015 * rim);
    return light + directLight(s, normalize(muzzle), flash, 0.14) + flash * bounce;
}

vec3 barrelGlow() {
    float tip = smoothstep(0.0, 1.0, vTip);
    float heat = max(uFireHeat, uParams.y / 2.1) * mix(0.43, 1.0, tip);
    vec3 red = vec3(0.46, 0.005, 0.001);
    vec3 orange = vec3(1.6, 0.18, 0.008);
    vec3 amber = vec3(2.7, 1.24, 0.095);
    vec3 glow = mix(red, orange, smoothstep(0.15, 0.68, heat));
    return mix(glow, amber, smoothstep(0.66, 1.0, heat)) * uParams.y * mix(0.09, 1.0, tip);
}

void main() {
    vec4 base = uBase * texture(uAlbedo, vUv);
    vec3 mrSample = texture(uMetalRough, vUv).rgb;
    vec2 mr = uMetallicRoughness * mrSample.bg;
    vec3 geometric = normalize(gl_FrontFacing ? vNormal : -vNormal);
    vec3 n = uHasNormal ? mappedNormal(geometric) : geometric;
    float eyeDistance = distance(uEye, vPosition);
    vec3 v = normalize(uEye - vPosition);
    float nv = clamp(dot(n, v), 0.001, 1.0);
    Surface s = Surface(n, v, base.rgb * (1.0 - mr.x) / PI, mix(vec3(0.04), base.rgb, mr.x),
                        clamp(mr.y, 0.08, 1.0), nv);

    bool team = uParams.w > 0.5;
    if (team) {
        vec3 dx = dFdx(n);
        vec3 dy = dFdy(n);
        float variance = min(1.0, dot(dx, dx) + dot(dy, dy));
        float cloth = (1.0 - smoothstep(0.03, 0.22, mr.x)) * smoothstep(0.50, 0.78, mr.y);
        float metal = smoothstep(0.32, 0.78, mr.x);
        float exposed = uHasOrmAo ? smoothstep(0.44, 0.98, mrSample.r) : 1.0;
        float wear = mix(0.14, 0.055, exposed);
        float rough = s.roughness + (1.0 - s.roughness) * (0.32 * cloth + metal * wear);
        rough = max(rough, 0.18 + 0.19 * metal);
        s.roughness = sqrt(min(1.0, rough * rough + 0.11 * variance));
        s.f0 *= 1.0 - 0.16 * cloth;
        float blue = smoothstep(0.005, 0.035, base.b - max(base.r, base.g));
        float distant = smoothstep(440.0, 1540.0, eyeDistance);
        s.diffuse *= 1.0 + vec3(0.02, 0.14, 0.32) * (cloth * blue * distant);
    }
    float rim = team ? pow(1.0 - clamp(dot(geometric, v), 0.0, 1.0), 2.95) : pow(1.0 - nv, 3.6);
    float ao = uHasOrmAo ? mix(1.0, mrSample.r, team ? 0.92 : 0.72) : 1.0;
    float visibility = 0.0;
    if (!uViewmodel && dot(s.n, SUN) > (team ? -0.10 : 0.0)) visibility = sunVisibility(s.n);
    vec3 light = indirectLight(s, ao, team ? visibility : 1.0);
    vec3 direct = uViewmodel ? studioLight(s, rim) : worldLight(s, rim, visibility);
    light += team ? direct * mix(1.0, ao, 0.46) : direct;
    light += uEmissive * (uHeatTip ? 1.0 : 1.0 + uParams.y);
    if (uHeatTip && uParams.y > 0.01) light += barrelGlow();
    vec3 impact = team ? 1.7 * light + vec3(1.0, 0.53, 0.30) * (0.27 + 0.82 * rim) : vec3(3.0, 2.0, 1.5);
    light = mix(light, impact, clamp(uParams.x, 0.0, 1.0));
    float fog = uViewmodel ? 0.0 : smoothstep(1450.0, 4200.0, eyeDistance);
    if (team) fog *= 0.41;
    vec3 color = clamp((srgb(aces(light)) - 0.5) * 1.045 + 0.5, 0.0, 1.0);
    fragColor = vec4(mix(color, vec3(228, 192, 147) / 255.0, fog), base.a * uParams.z);
}
