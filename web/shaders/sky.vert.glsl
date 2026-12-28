#version 300 es
uniform mat4 uView;
uniform mat4 uProj;
out vec3 vRay;

void main() {
    vec2 clip = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2) * 2.0 - 1.0;
    vec3 eyeRay = vec3(clip / vec2(uProj[0][0], uProj[1][1]), -1.0);
    vRay = eyeRay * mat3(uView);
    gl_Position = vec4(clip, 1.0, 1.0);
}
