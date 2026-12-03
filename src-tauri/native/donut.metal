#include <metal_stdlib>
using namespace metal;

// The first pass renders one depth-tested light and tint sample per glyph cell.
struct Vertex {
    packed_float3 position;
    packed_float3 normal;
};

struct CellUniforms {
    float4 rotationX;
    float4 rotationY;
    float4 rotationZ;
    float4 projection; // aspect, focal length, treble, two-sided lighting
};

struct CellSample {
    float4 clip [[position]];
    float light;
    float tint;
};

vertex CellSample donut_cells(uint i [[vertex_id]],
                              const device Vertex *mesh [[buffer(0)]],
                              constant CellUniforms &u [[buffer(1)]]) {
    float3 p = mesh[i].position;
    float3 n = mesh[i].normal;
    float3 x = u.rotationX.xyz, y = u.rotationY.xyz, z = u.rotationZ.xyz;
    float3 rotated = float3(dot(p, x), dot(p, y), dot(p, z));
    float3 normal = float3(dot(n, x), dot(n, y), dot(n, z));
    if (u.projection.w != 0.0 && normal.z < 0.0) normal = -normal;
    float distance = 5.0 - rotated.z;
    float focal = u.projection.y;
    float diffuse = max(0.0, dot(normal, float3(-0.43, 0.62, 0.655)));
    float rim = pow(1.0 - min(abs(normal.z), 1.0), 3.0);
    float specular = pow(max(0.0, dot(normal, float3(-0.24, 0.35, 0.905))), 18.0);
    float light = 0.055 + diffuse * 0.66 + specular * (0.36 + u.projection.z * 0.2) + rim * 0.095;
    float tint = (normal.x * 0.5 + 0.5) * 0.7 + (1.0 - normal.z) * 0.14 + u.projection.z * 0.1;
    return {float4(rotated.x * focal / u.projection.x, rotated.y * focal,
                   (distance - 2.0) * 0.2, distance), saturate(light), saturate(tint)};
}

fragment float4 donut_light(CellSample in [[stage_in]]) {
    return float4(in.light, in.tint, 0.0, 1.0);
}

// The second pass draws the glyph atlas directly at drawable resolution.
// Sampling the cell texture at integer coordinates preserves the glyph grid.
struct WallpaperVertex {
    float4 clip [[position]];
    float2 uv;
};

vertex WallpaperVertex donut_fullscreen(uint i [[vertex_id]]) {
    float2 p = float2((i << 1) & 2, i & 2);
    return {float4(p * 2.0 - 1.0, 0.0, 1.0), float2(p.x, 1.0 - p.y)};
}

struct AtmosphereParticle {
    float4 geometry;
    float4 color;
};

struct AtmosphereVertex {
    float4 clip [[position]];
    float2 local;
    float shape;
    float4 color;
};

constant float2 atmosphereCorners[6] = {
    float2(-1, -1), float2(1, -1), float2(-1, 1),
    float2(-1, 1), float2(1, -1), float2(1, 1),
};

vertex AtmosphereVertex photo_atmosphere_vertex(uint vertexID [[vertex_id]], uint particleID [[instance_id]],
    constant float2 &size [[buffer(0)]], constant AtmosphereParticle *particles [[buffer(1)]]) {
    AtmosphereParticle particle = particles[particleID];
    float2 local = atmosphereCorners[vertexID];
    float2 position = (particle.geometry.xy + local * particle.geometry.z) / size;
    return {float4(position * float2(2, -2) + float2(-1, 1), 0, 1), local, particle.geometry.w, particle.color};
}

fragment float4 photo_atmosphere_fragment(AtmosphereVertex in [[stage_in]]) {
    float distance = length(in.local) - 0.8;
    if (in.shape > 4.0) {
        float angle = in.shape - 6.0;
        float2 axis = float2(cos(angle), sin(angle));
        distance = length(float2(dot(in.local, axis) / 0.56, dot(in.local, float2(-axis.y, axis.x)))) - 0.8;
    } else if (in.shape > 0.5) {
        float strokes = min(abs(in.local.x), abs(in.local.y));
        if (in.shape > 1.5) {
            strokes = min(abs(in.local.x), min(abs(dot(in.local, float2(0.5, 0.866))),
                                                abs(dot(in.local, float2(0.5, -0.866)))));
        }
        distance = max(strokes - 0.14, distance);
    }
    float edge = max(fwidth(distance) * 0.65, 0.015);
    return float4(in.color.rgb, in.color.a * (1 - smoothstep(-edge, edge, distance)));
}

// Artwork-space patch bounded to the water left of the torii's reflection.
vertex WallpaperVertex torii_water_vertex(uint i [[vertex_id]], constant float4 *u [[buffer(0)]]) {
    float2 f=atmosphereCorners[i]*0.5+0.5;
    float2 q=f*float2(8.4,8)-float2(7,4);
    float2 p=u[0].xy+q*u[0].zw;
    return {float4(p*float2(2,-2)+float2(-1,1),0,1),q};
}
fragment float4 torii_water_fragment(WallpaperVertex in [[stage_in]], constant float4 *u [[buffer(0)]]) {
    float x=in.uv.x,y=in.uv.y,back=-x;
    float beat=u[1].x;
    float spine=.27*clamp(-x,0.,2.)*sin(beat+1.75*x);
    float girth=.80*sqrt(max(0.,1.-powr(abs((x+.11)/1.07),2.)));
    float tail=saturate((-x-.93)/.84);
    float fin=x<-.86&&x>-1.88?.13+.69*tail:0.;
    float split=x<-1.48?(-1.48-x)*.83:0.;
    float shell=max(girth,fin),q=y-spine;
    float dorsal=.49*saturate(1.-abs((x+.32)/.42));
    float pectoral=(.23+.12*sin(beat*.5))*saturate(1.-abs((x-.20)/.30));
    float edge=shell+(q<0.?dorsal:pectoral);
    float fish=shell>0.?saturate((edge-abs(q))/.25)*(split>0.?saturate((abs(q)-split)/.15):1.)*u[1].y:0.;
    float opening=.37+.43*back+.20*u[1].w+.07*sin(1.5*back-beat*.13);
    float ripple=saturate((back+.4)/.8)*saturate((6.7-back)/3.8)*u[1].z;
    float side=abs(y+.40),band=saturate(1.-abs(side-opening)/.23)+.41*saturate(1.-abs(side-opening-.59)/.18);
    float wake=saturate(band*ripple*.49),bodyAlpha=fish*.77,waterAlpha=wake*(1.-bodyAlpha),alpha=bodyAlpha+waterAlpha;
    float cheek=saturate(1.-abs((x-.49)/.32)-abs((q+.11)/.47));
    float lit=.10+.57*saturate((q+.72)/1.28)+.31*saturate(1.-abs(q+.25)/.22)*girth+.32*cheek;
    float3 body=mix(float3(17,32,42)/255.,u[3].rgb,lit);
    return float4((body*bodyAlpha+u[2].rgb*waterAlpha)/max(.00001,alpha),alpha);
}

struct CourtyardMark { uchar kind, shade; packed_short2 p, a, b; ushort padding; };
struct CourtyardCatVertex {
    float4 position [[position]];
    float2 local;
    float2 center [[flat]], a [[flat]], b [[flat]];
    uint kind [[flat]];
    float shade [[flat]];
};
vertex CourtyardCatVertex courtyard_cat_vertex(uint vertexID [[vertex_id]], uint instance [[instance_id]],
        constant float4 *u [[buffer(0)]], device const CourtyardMark *marks [[buffer(1)]]) {
    const float2 corner[6]={{0,0},{1,0},{0,1},{0,1},{1,0},{1,1}};
    CourtyardMark mark=marks[instance];
    float2 p=float2(mark.p)/64, a=float2(mark.a)/64, b=float2(mark.b)/64;
    float2 lo,hi;
    if(mark.kind<2){
        float2 extent=abs(a)+abs(b);lo=p-extent;hi=p+extent;
    }else if(mark.kind==2){lo=min(p,min(a,b));hi=max(p,max(a,b));}
    else {float r=max(b.x,b.y);lo=min(p,a)-r;hi=max(p,a)+r;}
    float2 feather=1.2/u[0].zw;
    float2 local=mix(lo-feather,hi+feather,corner[vertexID]),px=u[0].xy+local*u[0].zw;
    CourtyardCatVertex out;
    out.position=float4(px*float2(2,-2)/u[1].xy+float2(-1,1),0,1);
    out.local=local;out.center=p;out.a=a;out.b=b;out.kind=mark.kind;out.shade=float(mark.shade)/255;
    return out;
}
inline float courtCross(float2 a,float2 b){return a.x*b.y-a.y*b.x;}
fragment float4 courtyard_cat_fragment(CourtyardCatVertex in [[stage_in]], constant float4 *u [[buffer(0)]]) {
    if(in.position.x>=u[1].z&&in.position.y<u[1].w)discard_fragment();
    float2 p=in.center,a=in.a,b=in.b,q=in.local;
    float distance=0,tone=in.shade;
    if(in.kind<2){
        float x=(q.x-p.x)/a.x, y=(q.y-p.y-x*a.y)/b.y;
        float f=length(float2(x,y))-1;
        float2 n=float2(x/a.x-y*a.y/(a.x*b.y),y/b.y);
        distance=-f/max(length(n)/max(length(float2(x,y)),.001),.001);
    }else if(in.kind==2){
        float signum=sign(courtCross(a-p,b-p));
        float t0=signum*courtCross(a-p,q-p)/max(.001,length(a-p));
        float t1=signum*courtCross(b-a,q-a)/max(.001,length(b-a));
        float t2=signum*courtCross(p-b,q-b)/max(.001,length(p-b));
        distance=min(t0,min(t1,t2))+.065;
    }else{
        float2 ab=a-p;float t=clamp(dot(q-p,ab)/max(dot(ab,ab),.00001),0.,1.);
        distance=mix(b.x,b.y,t)-length(q-(p+ab*t));

    }
    float aa=max(fwidth(distance),.001);
    if(in.kind==2)distance+=.34*aa;
    float coverage=saturate(.5+distance/aa);
    int2 grain=int2(floor(q/.41));grain=(grain%24+24)%24;
    int n=(grain.x*37+grain.y*71+grain.x*grain.y*19)%47;
    tone+=(n<8?7.:n>40?-5.:0.)/255.;
    if(in.kind==0)coverage*=in.shade;
    float3 color=mix(u[2].rgb,u[3].rgb,in.kind==0?0.:saturate(tone));
    return float4(color*coverage,coverage);
}

// The same source-space hinges, feather radii, and cubic ridges as the offline Reef renderer.
constant float4 reefAnchors[5] = {
    {.273,.524,.348,.457},{.363,.687,.369,.574},{.495,.746,.473,.636},
    {.631,.680,.661,.578},{.639,.392,.622,.464}
};
constant float3 reefCurls[5] = {
    {.118,.35,-.22},{.112,1.15,.31},{.128,1.95,-.32},{.112,2.60,.29},{.100,3.30,-.27}
};
constant float2 reefRidges[5][4] = {
    {{.482,.388},{.460,.530},{.321,.405},{.260,.474}},
    {{.494,.412},{.451,.654},{.316,.551},{.322,.714}},
    {{.516,.423},{.524,.602},{.406,.680},{.469,.775}},
    {{.549,.432},{.588,.591},{.666,.553},{.667,.678}},
    {{.556,.445},{.629,.527},{.707,.340},{.623,.369}}
};
constant float2 reefQuad[4] = {{-1,-1},{1,-1},{-1,1},{1,1}};

struct ReefCurlVertex {
    float4 position [[position]];
    float2 local;
    float2 center, hinge, rotation, surface;
    float radius, patchSide;
};

vertex ReefCurlVertex reef_curl_vertex(uint corner [[vertex_id]], uint arm [[instance_id]],
                                       constant float4 &crop [[buffer(0)]], constant float4 &timing [[buffer(1)]]) {
    ReefCurlVertex v;
    float4 anchor = reefAnchors[arm];
    float3 curl = reefCurls[arm];
    v.local = reefQuad[corner];
    v.center = crop.xy + crop.zw * anchor.xy;
    v.hinge = crop.xy + crop.zw * anchor.zw;
    v.radius = crop.w * curl.x;
    float beat = timing.z * M_PI_F / 5 - curl.y;
    float angle = curl.z * (sin(beat) + .42 * sin(2 * beat - .8));
    v.rotation = float2(cos(angle), sin(angle));
    v.surface = timing.xy;
    v.patchSide = timing.w;
    float2 uv = (v.center + v.radius * v.local) / v.surface;
    v.position = float4(uv * float2(2,-2) + float2(-1,1), 0, 1);
    return v;
}

float3 reef_curl_sample(ReefCurlVertex v, float2 local) {
    float2 delta = v.center + local * v.radius - v.hinge;
    float2 rotated = float2(dot(delta,v.rotation), dot(delta,float2(-v.rotation.y,v.rotation.x)));
    float2 uv = (v.hinge + rotated) / v.surface;
    float alpha = saturate((1 - length(local)) / .43);
    if (any(uv < 0) || any(uv >= 1)) alpha = 0;
    return float3(uv, alpha);
}

fragment float4 reef_painted_curl(ReefCurlVertex v [[stage_in]], texture2d<float> plate [[texture(0)]]) {
    constexpr sampler linearSampler(coord::normalized, address::clamp_to_edge, filter::linear);
    float3 sample = reef_curl_sample(v, v.local);
    return plate.sample(linearSampler, sample.xy) * sample.z;
}

fragment float4 reef_dither_curl(ReefCurlVertex v [[stage_in]], texture2d<uint,access::read> plate [[texture(0)]],
                                 constant float4 *colors [[buffer(0)]]) {
    // Browser Dither uses nearest-neighbor at both the feather patch and indexed plate.
    float2 local = (floor((v.local * .5 + .5) * v.patchSide) + .5) * (2 / v.patchSide) - 1;
    float3 sample = reef_curl_sample(v, local);
    uint2 grid(plate.get_width(), plate.get_height());
    uint2 cell = min(uint2(saturate(sample.xy) * float2(grid)), grid - 1);
    return colors[plate.read(cell).r] * sample.z;
}

struct ReefLightVertex { float4 position [[position]]; float2 local; float opacity; };

vertex ReefLightVertex reef_light_vertex(uint corner [[vertex_id]], uint instance [[instance_id]],
                                         constant float4 &crop [[buffer(0)]], constant float4 &timing [[buffer(1)]]) {
    uint arm = instance / 7, spot = instance % 7;
    float head = saturate(fract((timing.z - float(arm) * .62) / 10) * (10 / 5.6));
    float strength = sin(M_PI_F * head) * (.8 + .2 * sin(timing.z * M_PI_F * .6 + arm * .61));
    float p = max(0., head - float(6 - spot) * .028), q = 1-p;
    float2 center = q*q*q * reefRidges[arm][0] + 3*q*q*p * reefRidges[arm][1] +
                    3*q*p*p * reefRidges[arm][2] + p*p*p * reefRidges[arm][3];
    float2 local = reefQuad[corner];
    float radius = strength < .01 ? 0 : crop.w * (.007 + spot * .0036);
    float2 uv = (crop.xy + crop.zw * center + local * radius) / timing.xy;
    return { float4(uv * float2(2,-2) + float2(-1,1), 0, 1), local, strength * (spot + 1) * .057 };
}

fragment float4 reef_light(ReefLightVertex v [[stage_in]], constant float4 &tint [[buffer(0)]]) {
    return tint * (v.opacity * saturate(1 - length(v.local)));
}

struct PhotoUniforms {
    float4 motion; // pan x, pan y, zoom, phase
    float4 appearance; // bend strips, expression mix
    float4 colors[5];
    float4 nextColors[5];
    float4 restColors[5];
};

struct AtlasSpiralUniforms {
    float4 geometry; // center in height units, radius, drawable aspect
    float4 rotation; // cosine, sine
};

// Rotate the outer lip and orbital guide at full texture resolution. The
// smaller chamber mask below adds the leading motion around the umbilicus.
float2 atlas_outer(float2 uv, constant AtlasSpiralUniforms &spiral) {
    if (spiral.geometry.z == 0) return uv;
    float2 aspect = float2(spiral.geometry.w, 1);
    float2 offset = uv * aspect - spiral.geometry.xy;
    float reach = spiral.geometry.z * (0.63 / 0.245);
    if (dot(offset, offset) >= reach * reach) return uv;
    float2 cs = spiral.rotation.zw;
    float2 rotated = float2(dot(offset, cs), dot(offset, float2(-cs.y, cs.x)));
    float2 sample = (spiral.geometry.xy + rotated) / aspect;
    // Match the browser at a cropped page edge. Sampling outside would stretch
    // the last row or column into the turning specimen.
    return any(sample < 0.) || any(sample > 1.) ? uv : sample;
}

float3 atlas_sample(float2 uv, constant AtlasSpiralUniforms &spiral) {
    float radius = spiral.geometry.z;
    if (radius == 0) return float3(0);
    float2 aspect = float2(spiral.geometry.w, 1);
    float2 offset = uv * aspect - spiral.geometry.xy;
    float distance2 = dot(offset, offset);
    if (distance2 >= radius * radius) return float3(0);
    float2 rotated = float2(dot(offset, spiral.rotation.xy), dot(offset, float2(-spiral.rotation.y, spiral.rotation.x)));
    float2 sample = (spiral.geometry.xy + rotated) / aspect;
    if (any(sample < 0) || any(sample > 1)) return float3(0);
    float mask = 1 - saturate((sqrt(distance2) / radius - 0.56) / 0.44);
    return float3(sample, mask);
}

float2 photo_position(float2 uv, float4 motion) {
    return (uv - 0.5 - motion.xy) / motion.z + 0.5;
}

float2 photo_bend(float2 uv, float phase) {
    float strip = (clamp(floor(uv.x * 32.0), 0.0, 31.0) + 0.5) / 32.0;
    float edge = smoothstep(0.0, 1.0, (abs(strip - 0.5) - 0.18) / 0.32);
    uv.y -= sin(phase * 0.85 + strip * 4.2) * 0.0014 * edge;
    return uv;
}

// Invert the browser's affine flex zones. The thorax and outer border stay pinned.
float2 photo_wings(float2 uv, constant float4 *wing) {
    if (wing[0].w == 0.0) return uv;
    float x = (uv.x - wing[0].x) / wing[0].y;
    float d = abs(x);
    if (d <= 0.036 || d >= 0.5) return uv;
    float4 side = x < 0 ? wing[1] : wing[2];
    if (side.z == 0 && side.w == 0 && side.y == 0.34) return uv;
    float source, lift;
    if (d < side.x) {
        float t = (d - 0.036) / (side.x - 0.036);
        source = mix(0.036, 0.175, t);
        lift = side.z * t;
    } else if (d < side.y) {
        float t = (d - side.x) / (side.y - side.x);
        source = mix(0.175, 0.34, t);
        lift = mix(side.z, side.w, t);
    } else {
        float t = (d - side.y) / (0.5 - side.y);
        source = mix(0.34, 0.5, t);
        lift = mix(side.w, 0.0, t);
    }
    return float2(wing[0].x + copysign(source * wing[0].y, x), uv.y - lift * wing[0].z);
}

// Map the brow, nose, gums and chin to their shared intermediate positions.
// Outside the face, always fetch the resting cel at its original coordinates.
constant float wolfRows[3][8] = {
    {.22,.393,.535,.702,.814,.853,.952,1}, {.22,.388,.526,.687,.793,.857,.957,1}, {.22,.365,.468,.581,.684,.916,.977,1}
};
constant float wolfPressure[8] = {0,.014,.011,-.003,-.009,.022,.009,0};
float2 portrait_body(float2 uv,constant float4 *body) {
    uint count=uint(body[1].x);
    if(count==0)return uv;
    float2 p=(uv-body[0].xy)/body[0].zw,offset=0.;
    for(uint i=0;i<count;i++){
        float4 geom=body[2+i*2];
        float2 d=(p-geom.xy)*geom.zw;
        float q=saturate(1.-dot(d,d));
        offset+=body[3+i*2].xy*(q*q*(3.-2.*q));
    }
    float edge=smoothstep(0.,.21,min(min(p.x,1.-p.x),min(p.y,1.-p.y)));
    return uv-offset*edge*body[0].zw;
}
float2 portrait_lid(float2 uv,constant float4 *rig) {
    if(rig[1].x>=0.)return uv;
    float2 p=(uv-rig[0].xy)/rig[0].zw; bool fox=rig[1].x==-1., right=p.x>.5;
    float blink=right?rig[1].z:rig[1].y; if(blink<=0.)return uv;
    float radius=fox?.061:.063, center=fox?.410:.396; if(right)center=1.-center;
    float dx=p.x-center; if(abs(dx)>=radius)return uv;
    dx=((floor((dx/radius+1.)*8.)+.5)/8.-1.)*radius;
    float baseline=(fox?.480:.474)+dx*(right?-1.:1.)*(fox?1.08:.60);
    float y=p.y-baseline; if(abs(y)>=.095)return uv;
    float weight=smoothstep(0.,1.,1.-dx*dx/(radius*radius));
    float top=-.034+.064*blink*weight,bottom=.034-.002*blink*weight;
    float local=y<top?mix(-.095,-.034,(y+.095)/(top+.095)):
                y<bottom?mix(-.034,.034,(y-top)/(bottom-top)):mix(.034,.095,(y-bottom)/(.095-bottom));
    return float2(uv.x,rig[0].y+rig[0].w*(baseline+local));
}
float4 wolf_sample(float2 uv,constant float4 *wolf) {
    float2 p=(uv-wolf[0].xy)/wolf[0].zw;
    if(p.x<.26||p.x>=.74||p.y<.22||p.y>=1.)return float4(uv.y,uv.y,0,0);
    float cx=.26+(floor((p.x-.26)/.03)+.5)*.03;
    float influence=smoothstep(0.,1.,(.24-abs(cx-.5))/.115);
    uint a=uint(wolf[1].x), b=uint(wolf[1].y); float m=wolf[1].z;
    float from=.22,to=.22,dest=.22;
    for(uint k=1;k<8;k++){
        float nextFrom=mix(wolfRows[0][k],wolfRows[a][k],influence);
        float nextTo=mix(wolfRows[0][k],wolfRows[b][k],influence);
        float end=mix(nextFrom,nextTo,m)+wolf[1].w*wolfPressure[k]*influence;
        if(p.y<=end){
            float f=(p.y-dest)/(end-dest);
            float teeth=b>a?smoothstep(.10,.34,m):1.-smoothstep(.10,.34,1.-m);
            return float4(wolf[0].y+wolf[0].w*mix(from,nextFrom,f),wolf[0].y+wolf[0].w*mix(to,nextTo,f),
                          influence*(k==1?.58:1.),k>=4?mix(m,teeth,influence):m);
        }
        from=nextFrom;to=nextTo;dest=end;
    }
    return float4(uv.y,uv.y,0,0);
}

float4 photo_ink(uint index, constant float4 *inks, bool sourceRGB) {
    if (sourceRGB) return float4(float3(index / 36, (index / 6) % 6, index % 6) / 5.0, 1.0);
    return inks[index];
}

fragment float4 wallpaper_photo(WallpaperVertex in [[stage_in]],
                               texture2d<uint, access::read> indices [[texture(0)]],
                               texture2d<uint, access::read> nextIndices [[texture(2)]],
                               texture2d<uint, access::read> restIndices [[texture(3)]],
                               constant float4 *wolf [[buffer(4)]],
                                  constant float4 *body [[buffer(5)]],
                               constant PhotoUniforms &u [[buffer(0)]],
                               constant float4 *wing [[buffer(2)]],
                               constant AtlasSpiralUniforms &spiral [[buffer(3)]]) {
    float2 uv = photo_position(portrait_body(in.uv,body), u.motion);
    if (u.appearance.x != 0.0) uv = photo_bend(uv, u.motion.w);
    uv = portrait_lid(photo_wings(uv, wing),wolf);
    uv = atlas_outer(uv, spiral);
    float2 grid = float2(indices.get_width(), indices.get_height());
    uint2 cell = uint2(clamp(uv * grid, float2(0.0), grid - 0.0001));
    bool sourceRGB = u.appearance.z > 0.5;
    if(wolf[0].z>0. && wolf[1].x>=0.) {
        float4 sample=wolf_sample(uv,wolf);
        uint2 a=uint2(clamp(float2(uv.x,sample.x)*grid,0.,grid-.0001));
        uint2 b=uint2(clamp(float2(uv.x,sample.y)*grid,0.,grid-.0001));
        return mix(photo_ink(restIndices.read(cell).r, u.restColors, sourceRGB),mix(photo_ink(indices.read(a).r, u.colors, sourceRGB),photo_ink(nextIndices.read(b).r, u.nextColors, sourceRGB),sample.w),sample.z);
    }
    float4 color = photo_ink(indices.read(cell).r, u.colors, sourceRGB);
    if (u.appearance.y > 0.0) color = mix(color, photo_ink(nextIndices.read(cell).r, u.nextColors, sourceRGB), u.appearance.y);
    float3 atlas = atlas_sample(in.uv, spiral);
    if (atlas.z > 0) {
        uint2 rotated = uint2(min(atlas.xy * grid, grid - 0.0001));
        color = mix(color, photo_ink(indices.read(rotated).r, u.colors, sourceRGB), atlas.z);
    }
    return color;
}

struct PhotoGlyphUniforms {
    float4 motion;
    float4 appearance; // bend strips, expression mix, neutral paper
};

float2 photo_glyph_position(float2 uv, constant PhotoGlyphUniforms &u, float2 grid, constant float4 *wing) {
    uv = photo_position(uv, u.motion);
    if (u.appearance.x != 0.0) uv = photo_bend(uv, u.motion.w);
    return clamp(photo_wings(uv, wing) * grid, float2(0.0), grid - 0.0001);
}

float3 photo_glyph_color(float2 cell, texture2d<float, access::read> cells, texture2d<float> atlas, constant PhotoGlyphUniforms &u) {
    constexpr sampler glyphSampler(coord::normalized, address::clamp_to_edge, filter::linear);
    float3 paper = (u.appearance.z > 0.5 ? float3(6.0) : float3(5.0, 6.0, 7.0)) / 255.0;
    float4 ink = cells.read(uint2(cell));
    uint code = uint(round(ink.a * 255.0));
    if (code < 32) return paper;
    uint index = code - 32;
    float2 atlasCell = float2(index % 16, index / 16);
    float2 inset = (0.5 + fract(cell) * float2(31.0, 47.0)) / float2(32.0, 48.0);
    float coverage = atlas.sample(glyphSampler, (atlasCell + inset) / float2(16.0, 6.0)).r;
    return mix(mix(paper, ink.rgb, u.appearance.w), ink.rgb, coverage);
}

fragment float4 wallpaper_photo_glyph(WallpaperVertex in [[stage_in]],
                                     texture2d<float, access::read> cells [[texture(0)]],
                                     texture2d<float> atlas [[texture(1)]],
                                     texture2d<float, access::read> nextCells [[texture(2)]],
                                     texture2d<float, access::read> restCells [[texture(3)]],
                                     constant float4 *wolf [[buffer(4)]],
                                  constant float4 *body [[buffer(5)]],
                                     constant PhotoGlyphUniforms &u [[buffer(0)]],
                                     constant float4 *wing [[buffer(2)]]) {
    float2 bodyUV=portrait_body(in.uv,body);
    float2 cell = photo_glyph_position(portrait_lid(bodyUV,wolf), u, float2(cells.get_width(), cells.get_height()), wing);
    if(wolf[0].z>0. && wolf[1].x>=0.) {
        float2 grid=float2(cells.get_width(),cells.get_height()); float4 sample=wolf_sample(bodyUV,wolf);
        float2 a=clamp(float2(bodyUV.x,sample.x)*grid,0.,grid-.0001), b=clamp(float2(bodyUV.x,sample.y)*grid,0.,grid-.0001);
        return float4(mix(photo_glyph_color(cell,restCells,atlas, u),mix(photo_glyph_color(a,cells,atlas, u),photo_glyph_color(b,nextCells,atlas, u),sample.w),sample.z),1.);
    }
    float3 color = photo_glyph_color(cell, cells, atlas, u);
    if (u.appearance.y > 0.0) color = mix(color, photo_glyph_color(cell, nextCells, atlas, u), u.appearance.y);
    return float4(color, 1.0);
}

float3 photo_braille_color(float2 cell, float antialias, texture2d<float, access::read> cells, bool neutral) {
    constexpr uint bits[8] = {1, 8, 2, 16, 4, 32, 64, 128};
    float3 paper = (neutral ? float3(6.0) : float3(5.0, 6.0, 7.0)) / 255.0;
    float4 ink = cells.read(uint2(cell));
    uint mask = uint(round(ink.a * 255.0));
    float2 local = fract(cell);
    uint2 dotPosition = uint2(local * float2(2.0, 4.0));
    float2 center = float2(0.29, 0.18) + float2(dotPosition) * float2(0.42, 0.2133);
    float distance = length((local - center) * float2(1.0, 1.58));
    float coverage = 1.0 - smoothstep(0.104 - antialias, 0.104 + antialias, distance);
    if ((mask & bits[dotPosition.y * 2 + dotPosition.x]) == 0) coverage = 0.0;
    return mix(paper, ink.rgb, coverage);
}

fragment float4 wallpaper_photo_braille(WallpaperVertex in [[stage_in]],
                                       texture2d<float, access::read> cells [[texture(0)]],
                                       texture2d<float, access::read> nextCells [[texture(2)]],
                                     texture2d<float, access::read> restCells [[texture(3)]],
                                     constant float4 *wolf [[buffer(4)]],
                                  constant float4 *body [[buffer(5)]],
                                       constant PhotoGlyphUniforms &u [[buffer(0)]],
                                       constant float4 *wing [[buffer(2)]]) {
    float2 grid = float2(cells.get_width(), cells.get_height());
    float2 bodyUV=portrait_body(in.uv,body);
    float2 cell = photo_glyph_position(portrait_lid(bodyUV,wolf), u, grid, wing);
    float antialias = min(0.095, max(dfdx(in.uv.x) * grid.x, dfdy(in.uv.y) * grid.y * 1.58) * 0.5);
    if(wolf[0].z>0. && wolf[1].x>=0.) {
        float4 sample=wolf_sample(bodyUV,wolf);
        float2 a=clamp(float2(bodyUV.x,sample.x)*grid,0.,grid-.0001), b=clamp(float2(bodyUV.x,sample.y)*grid,0.,grid-.0001);
        return float4(mix(photo_braille_color(cell,antialias,restCells, u.appearance.z > 0.5),mix(photo_braille_color(a,antialias,cells, u.appearance.z > 0.5),photo_braille_color(b,antialias,nextCells, u.appearance.z > 0.5),sample.w),sample.z),1.);
    }
    float3 color = photo_braille_color(cell, antialias, cells, u.appearance.z > 0.5);
    if (u.appearance.y > 0.0) color = mix(color, photo_braille_color(cell, antialias, nextCells, u.appearance.z > 0.5), u.appearance.y);
    return float4(color, 1.0);
}

// One screen-blended draw places the receiver sweep, sampled echoes and panel
// light in artwork coordinates. The room and the engraved glass use the plate.
struct DelayMark { float4 shape, style; };
struct DelayVertex {
    float4 position [[position]];
    float2 local;
    float4 shape [[flat]];
    float4 style [[flat]];
};

vertex DelayVertex delay_line_vertex(uint corner [[vertex_id]], uint id [[instance_id]],
                                     constant float4 &placement [[buffer(0)]],
                                     constant DelayMark *marks [[buffer(1)]]) {
    DelayMark mark = marks[id];
    float2 unit = float2(corner & 1, corner >> 1);
    float2 center = float2(.6463, .4045), radii = float2(.203, .327);
    float2 p, art;
    if (mark.style.x == 2.) {
        p = mix(float2(-1.38, -1.08), float2(1., 1.), unit);
        art = float2(.863, .934) + p * float2(.049, .062);
    } else {
        if (mark.style.x == 0.) {
            p = mix(float2(0., -.72), float2(1., .041), unit);
        } else {
            float r = mark.shape.x, span = mark.shape.z, pad = mark.shape.w * .5 + .018;
            float height = r * sin(span) + pad;
            p = mix(float2(r * cos(span) - pad, -height), float2(r + pad, height), unit);
        }
        float2 radial = float2(cos(mark.shape.y), sin(mark.shape.y));
        art = center + radii * (p.x * radial + p.y * float2(-radial.y, radial.x));
    }
    float2 display = placement.xy + placement.zw * art;
    return {float4(display * float2(2., -2.) + float2(-1., 1.), 0., 1.), p, mark.shape, mark.style};
}

float delay_coverage(float signedDistance) {
    return saturate(.5 - signedDistance / max(fwidth(signedDistance), .0001));
}

fragment float4 delay_line_light(DelayVertex in [[stage_in]]) {
    const float3 ink = float3(38., 238., 79.) / 255., hot = float3(194., 255., 161.) / 255.;
    float2 p = in.local;
    if (in.style.x == 0.) {
        float radius = length(p), aft = -atan2(p.y, p.x);
        if (radius >= 1. || aft < -.035 || aft > .82) return float4(0.);
        float edge = saturate((1. - radius) / .042) * saturate(radius / .055);
        float head = exp(-aft * aft / (.00011 + .00005 * radius));
        float trail = aft < 0. ? 0. : .46 * exp(-aft * 4.9) * saturate((.82 - aft) / .16);
        float light = saturate(.8 * head + trail) * edge * (.46 + .54 * sqrt(radius));
        return float4(mix(ink, hot, head) * light, 0.);
    }
    if (in.style.x == 1.) {
        float bearing = clamp(atan2(p.y, p.x), -in.shape.z, in.shape.z);
        float distance = length(p - in.shape.x * float2(cos(bearing), sin(bearing)));
        float strength = in.style.y * delay_coverage(distance - .5 * in.shape.w);
        return float4(mix(ink, hot, in.style.z) * strength, 0.);
    }
    const float3 amber = float3(255., 148., 14.) / 255., filament = float3(255., 228., 154.) / 255.;
    float t = saturate((length(p) - .1) / .9);
    float halo = t < .4 ? mix(1., 105. / 255., t / .4) : (105. / 255.) * (1. - t) / .6;
    float3 light = amber * (.64 * in.style.y * halo);
    float core = delay_coverage(length(p / float2(.135, .16)) - 1.);
    light += (1. - light) * filament * (.78 * in.style.y * core);
    // Project onto the shallow quadratic panel lip, using the x coordinate
    // as a first estimate and one Newton step for its nearest parameter.
    const float2 a = float2(-1.34, -.95), b = float2(-.53, -1.04), c = float2(.49, -.93);
    float u = saturate((p.x - a.x) / (c.x - a.x));
    float2 q = mix(mix(a, b, u), mix(b, c, u), u), tangent = 2. * mix(b - a, c - b, u);
    u = saturate(u - dot(q - p, tangent) / dot(tangent, tangent));
    q = mix(mix(a, b, u), mix(b, c, u), u);
    float lip = delay_coverage(length(p - q) - .0185);
    light += (1. - light) * amber * (.42 * in.style.y * lip);
    return float4(light, 0.);
}

struct PaintedUniforms {
    float4 motion;
    float4 appearance; // bend, tint, preserve warm accents, glow strength
    float4 geometry; // display size in points, eye count, grain opacity
    float4 effects; // grain tile, expression mix
    float4 dark;
    float4 light;
};

float4 photo_tint(float4 pixel, constant PaintedUniforms &u) {
    if (u.appearance.y != 0.0 && pixel.a > 0.0) {
        float3 rgb = saturate(pixel.rgb / pixel.a);
        bool warm = rgb.r > 105.0 / 255.0 && rgb.r > rgb.g * 1.32 && rgb.r > rgb.b * 1.48
                    && rgb.r - min(rgb.g, rgb.b) > 55.0 / 255.0;
        if (u.appearance.z == 0.0 || !warm) {
            float tone = pow(dot(rgb, float3(0.299, 0.587, 0.114)), 0.93);
            pixel.rgb = mix(u.dark.rgb, u.light.rgb, tone) * pixel.a;
        }
    }
    return pixel;
}

fragment float4 wallpaper_painted(WallpaperVertex in [[stage_in]],
                                  texture2d<float> photo [[texture(0)]],
                                  texture2d<float, access::read> grain [[texture(1)]],
                                  texture2d<float> nextPhoto [[texture(2)]],
                                  texture2d<float> restPhoto [[texture(3)]],
                                  constant float4 *wolf [[buffer(4)]],
                                  constant float4 *body [[buffer(5)]],
                                  constant PaintedUniforms &u [[buffer(0)]],
                                  constant float2 *eyes [[buffer(1)]],
                                  constant float4 *wing [[buffer(2)]],
                                  constant AtlasSpiralUniforms &spiral [[buffer(3)]]) {
    constexpr sampler imageSampler(coord::normalized, address::clamp_to_edge, filter::linear);
    float2 position = photo_position(portrait_body(in.uv,body), u.motion);
    float2 uv = portrait_lid(photo_wings(u.appearance.x != 0.0 ? photo_bend(position, u.motion.w) : position, wing),wolf);
    uv = atlas_outer(uv, spiral);
    float4 pixel = photo_tint(photo.sample(imageSampler, uv), u);
    if (u.effects.y > 0.0) pixel = mix(pixel, photo_tint(nextPhoto.sample(imageSampler, uv), u), u.effects.y);
    if(wolf[0].z>0. && wolf[1].x>=0.) {
        float4 sample=wolf_sample(uv,wolf);
        float4 a=photo_tint(photo.sample(imageSampler,float2(uv.x,sample.x)),u);
        float4 b=photo_tint(nextPhoto.sample(imageSampler,float2(uv.x,sample.y)),u);
        pixel=mix(photo_tint(restPhoto.sample(imageSampler,uv),u),mix(a,b,sample.w),sample.z);
    }
    float3 atlas = atlas_sample(in.uv, spiral);
    if (atlas.z > 0) {
        float4 rotated = photo_tint(photo.sample(imageSampler, atlas.xy), u);
        pixel = rotated * atlas.z + pixel * (1 - rotated.a * atlas.z);
    }
    float3 color = pixel.rgb + u.dark.rgb * (1.0 - pixel.a);
    float radius = max(3.0, u.geometry.x * 0.009);
    for (uint i = 0; i < uint(u.geometry.z); ++i) {
        float2 offset = (position - eyes[i]) * u.geometry.xy / radius;
        float squaredDistance = dot(offset, offset);
        if (squaredDistance < 1.0) {
            float distance = sqrt(squaredDistance);
            float3 center = float3(255.0, 155.0, 72.0) * (112.0 / (255.0 * 255.0));
            float3 inner = float3(255.0, 69.0, 40.0) * (73.0 / (255.0 * 255.0));
            float3 glow = distance < 0.3 ? mix(center, inner, distance / 0.3) : inner * ((1.0 - distance) / 0.7);
            color += (1.0 - color) * glow * u.appearance.w;
        }
    }
    if (u.geometry.w > 0.0) {
        uint2 xy = (uint2(in.uv * u.geometry.xy) & uint2(127)) + uint2(0, uint(u.effects.x) * 128);
        float noise = grain.read(xy).r;
        float3 curve = select(((16.0 * color - 12.0) * color + 4.0) * color, sqrt(color), color > 0.25);
        float3 blend = noise < 0.5 ? color - (1.0 - 2.0 * noise) * color * (1.0 - color)
                                   : color + (2.0 * noise - 1.0) * (curve - color);
        color = mix(color, blend, u.geometry.w);
    }
    return float4(color, 1.0);
}

struct GlyphUniforms {
    float4 ink;
    float4 accent;
    float4 appearance; // glow in x, Dither mode in y
    float4 tones[4];
};

fragment float4 donut_glyphs(WallpaperVertex in [[stage_in]],
                             texture2d<float, access::read> cells [[texture(0)]],
                             texture2d<float> atlas [[texture(1)]],
                             constant GlyphUniforms &u [[buffer(0)]]) {
    constexpr sampler glyphSampler(coord::normalized, address::clamp_to_edge, filter::linear);
    float2 grid = float2(cells.get_width(), cells.get_height());
    float2 cell = min(in.uv * grid, grid - 0.0001);
    float4 sample = cells.read(uint2(cell));
    float3 paper = float3(4.0, 5.0, 6.0) / 255.0;
    if (sample.a == 0.0) return float4(paper, 1.0);
    if (u.appearance.y != 0.0) {
        constexpr uint bayer[16] = {0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5};
        uint2 tile = uint2(cell) & 3;
        float threshold = (float(bayer[tile.y * 4 + tile.x]) + 0.5) / 16.0;
        float scaled = saturate(sample.r) * 3.0;
        uint tone = min(uint(scaled) + uint(fract(scaled) > threshold), 3u);
        return u.tones[tone];
    }

    float level = pow(sample.r, 0.78) * 12.0;
    float lower = floor(level);
    float higher = min(lower + 1.0, 12.0);
    float blend = smoothstep(0.16, 0.84, fract(level));
    float2 tile = fract(cell);
    float2 glyphPixels = float2(atlas.get_width() / 16, atlas.get_height() / 3);
    float2 inset = (0.5 + tile * (glyphPixels - 1.0)) / glyphPixels;
    float a = atlas.sample(glyphSampler, (float2(lower, 0.0) + inset) / float2(16.0, 3.0)).r;
    float b = atlas.sample(glyphSampler, (float2(higher, 0.0) + inset) / float2(16.0, 3.0)).r;
    float strength = min(1.32, 0.46 + sqrt(sample.r) * 0.98) * (1.0 + u.appearance.x * 0.08);
    return float4(paper + mix(u.ink.rgb, u.accent.rgb, sample.g) * strength * mix(a, b, blend), 1.0);
}
