#version 300 es
precision highp float;
in vec2 vUv;
in vec4 vColor;
out vec4 fragColor;

void main() {
    float mode = floor(vUv.x * 0.5);
    vec2 uv = vec2(vUv.x - mode * 2.0, vUv.y);
    vec2 p = abs(uv * 2.0 - 1.0);
    float r = length(p);
    float aa = min(fwidth(r) * 0.5, 0.16);
    vec3 color = vColor.rgb;
    float a = vColor.a;
    vec3 hot = mix(color, vec3(1.0, 0.97, 0.88), 0.84);
    vec3 glow;
    if (mode == 0.0) {
        float halo = 1.0 - smoothstep(0.0, 1.0, r);
        glow = color * vec3(1.0, 0.85, 0.62) * halo * halo + hot * exp(-22.0 * r * r);
    } else if (mode == 1.0) {
        float penumbra = 1.0 - smoothstep(0.14, 0.98, r);
        float core = 1.0 - smoothstep(0.0, 0.56, r);
        float alpha = clamp(a * (0.52 * penumbra + 0.58 * core), 0.0, 0.92);
        fragColor = vec4(color * alpha, alpha);
        return;
    } else if (mode == 2.0) {
        float taper = 1.0 - smoothstep(0.72, 1.0, p.x);
        float width = p.y / (0.35 + 0.65 * taper);
        glow = taper * (color * (1.0 - smoothstep(0.0, 1.0, width)) + hot * exp(-45.0 * width * width));
    } else if (mode == 3.0) {
        float axes = min(p.x, p.y);
        float diagonals = abs(p.x - p.y) * 0.7071;
        float spikes = exp(-axes * 38.0) + 0.8 * exp(-diagonals * 48.0);
        glow = (hot * 2.4 * exp(-26.0 * r * r) + color * (exp(-5.0 * r * r) + spikes))
             * (1.0 - smoothstep(0.36, 1.0, r));
    } else if (mode == 4.0) {
        float d = abs(r - 0.87);
        float ring = (1.0 - smoothstep(0.022, 0.09 + aa, d)) * (1.0 - smoothstep(0.96, 1.0, r));
        fragColor = vec4(color * ring * a, ring * a * 0.35);
        return;
    } else {
        float width = (1.0 - uv.y) * (0.82 + 0.18 * sin(uv.y * 8.0));
        float edge = p.x / max(width, 0.001);
        float plume = (1.0 - smoothstep(0.0, 1.0, edge)) * (1.0 - smoothstep(0.42, 1.0, uv.y));
        glow = plume * (color * vec3(1.0, 0.64, 0.22) + hot * 1.6 * exp(-5.0 * edge * edge - 3.6 * uv.y));
    }
    fragColor = vec4(glow * a, 0.0);
}
