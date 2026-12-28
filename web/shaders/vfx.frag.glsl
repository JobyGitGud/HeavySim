#version 300 es
precision highp float;
in vec2 vUv;
in vec4 vColor;
out vec4 fragColor;

void main() {
    vec2 gradient = fwidth(vUv);
    float beam = smoothstep(2.0, 5.0, gradient.y / max(gradient.x, 0.00001));
    float radial = 1.0 - smoothstep(0.16, 1.0, length(vUv));
    float stripe = (1.0 - smoothstep(0.1, 1.0, abs(vUv.y))) * (1.0 - smoothstep(0.9, 1.0, abs(vUv.x)));
    fragColor = vec4(vColor.rgb, vColor.a * mix(radial, stripe, beam));
}
