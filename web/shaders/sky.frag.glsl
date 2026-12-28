#version 300 es
precision highp float;
in vec3 vRay;
out vec4 fragColor;

void main() {
    vec3 ray = normalize(vRay);
    float h = ray.y;
    vec3 horizon = vec3(228, 192, 147);
    vec3 sky = mix(horizon, vec3(156, 99, 64), smoothstep(0.0, 0.25, -h));
    sky = mix(sky, vec3(140, 180, 207), smoothstep(0.0, 0.24, h));
    sky = mix(sky, vec3(62, 114, 166), smoothstep(0.18, 0.85, h));
    float sun = max(dot(ray, normalize(vec3(520, 860, 360))), 0.0);
    sky += vec3(255, 240, 200) * (0.24 * pow(sun, 20.0) + 0.55 * smoothstep(0.9965, 0.9992, sun));
    fragColor = vec4(sky / 255.0, 1.0);
}
