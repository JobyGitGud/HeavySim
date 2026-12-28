#version 300 es
precision highp float;
in vec3 vRay;
uniform float uElapsed;
out vec4 fragColor;

float hash(vec2 p) {
    vec3 q = fract(p.xyx * vec3(0.1031, 0.1030, 0.0973));
    q += dot(q, q.yzx + 33.33);
    return fract((q.x + q.y) * q.z);
}

float noise2d(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x),
               mix(hash(i + vec2(0, 1)), hash(i + 1.0), f.x), f.y);
}

float cloudField(vec2 p) {
    float density = 0.0;
    float amplitude = 0.53;
    for (int i = 0; i < 5; i++) {
        density += amplitude * noise2d(p);
        p = mat2(1.64, 1.23, -1.23, 1.64) * p + 7.1;
        amplitude *= 0.5;
    }
    return density;
}

void main() {
    vec3 ray = normalize(vRay);
    vec3 sunDir = normalize(vec3(520, 860, 360));
    float h = ray.y;
    vec3 sky = mix(vec3(228, 192, 147), vec3(156, 99, 64), smoothstep(0.0, 0.25, -h));
    sky = mix(sky, vec3(140, 180, 207), smoothstep(0.0, 0.24, h));
    sky = mix(sky, vec3(62, 114, 166), smoothstep(0.18, 0.85, h));
    float sun = max(dot(ray, sunDir), 0.0);
    vec3 sunlight = vec3(255, 240, 200);
    sky += sunlight * (0.17 * pow(sun, 12.0) + 0.27 * pow(sun, 110.0));
    if (h > 0.04) {
        vec2 p = ray.xz * vec2(2.2, 3.1) / (h + 0.13) + vec2(0.008, 0.002) * uElapsed;
        float density = cloudField(p);
        float cover = smoothstep(0.47, 0.63, density) * smoothstep(0.04, 0.24, h);
        float edge = density - cloudField(p + sunDir.xz * 0.22);
        float light = clamp(0.74 + 2.5 * edge - 1.8 * (density - 0.55) + 0.23 * sun, 0.0, 1.0);
        vec3 cloud = mix(vec3(140, 143, 170), vec3(255, 235, 197), light);
        sky = mix(sky, cloud, cover * 0.91);
    }
    float disc = 1.0 - smoothstep(0.016, 0.019, length(ray - sunDir));
    fragColor = vec4(sky / 255.0 + sunlight / 255.0 * disc, 1.0);
}
