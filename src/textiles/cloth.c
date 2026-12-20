// Freestanding wasm32. Build with npm run cloth (Zig 0.15.2).
// Keep the projection order and precision of the fixed-step solver: a small
// change to one contact propagates to every subsequent constraint in a fold.
#define EXPORT(fn) __attribute__((export_name(#fn))) void fn
#define sq(x) ((x)*(x))
typedef struct { double x,y,z; } Vec;
typedef struct { double lo[3],hi[3]; } Box;
typedef struct { Vec p,old,bind,motion,push,carrier; double radius,load; int sheet,x,y,free,next; } Knot;
typedef struct { int first,end,flags,disturbed; } Sheet;
typedef struct { int a,b; double k,length; } Link;
enum { NEAR=1, AWAKE=2, TAILORED=4, ARTICLE=8, PATTERN=16, DUVET=32, SLIDING=64, MOVING=128 };
_Static_assert(sizeof(Knot)==23*8 && sizeof(Sheet)==16 && sizeof(Link)==24, "cloth.js buffer layout");
static inline double min(double a,double b){return a<b?a:b;}
static inline double max(double a,double b){return a>b?a:b;}
static inline Vec sub(Vec a,Vec b){return (Vec){a.x-b.x,a.y-b.y,a.z-b.z};}
static inline Vec mul(Vec v,double k){return (Vec){v.x*k,v.y*k,v.z*k};}
static inline Vec mix(Vec a,Vec b,double t){return (Vec){a.x+(b.x-a.x)*t,a.y+(b.y-a.y)*t,a.z+(b.z-a.z)*t};}
static inline double length2(Vec v){return v.x*v.x+v.y*v.y+v.z*v.z;}
static inline void add(Vec *a,Vec b,double k){a->x+=b.x*k;a->y+=b.y*k;a->z+=b.z*k;}
// Match Vector3.clampLength, including its two rounding steps below the cap.
static inline Vec limit(Vec v,double cap){
  double len=__builtin_sqrt(length2(v));
  return mul(mul(v,len?1/len:1),min(cap,len));
}

// Keep the predicted velocity and both contact accumulators in the solver.
// The broad phase needs just the swept layer's bounds, not a copy of each knot.
EXPORT(predict)(Knot *nodes,int count,double drag,double fall,Box *box){
  for(int i=0;i<count;i++){
    Knot *n=nodes+i;
    if(!n->free)continue;
    n->motion=limit(mul(sub(n->p,n->old),drag),.046);
    n->old=n->p;
    add(&n->p,n->motion,1);n->p.y-=fall;
    n->push=n->carrier=(Vec){0};n->load=0;
    box->lo[0]=min(box->lo[0],n->p.x);box->hi[0]=max(box->hi[0],n->p.x);
    box->lo[1]=min(box->lo[1],n->p.y);box->hi[1]=max(box->hi[1],n->p.y);
    box->lo[2]=min(box->lo[2],n->p.z);box->hi[2]=max(box->hi[2],n->p.z);
  }
}

// Static friction travels with the supporting fold. Apply it only after the
// last obstacle and chair sweep, in the frame of the load-bearing knots.
EXPORT(friction)(Knot *nodes,int count){
  for(int i=0;i<count;i++){
    Knot *n=nodes+i;
    if(!n->free||!n->load)continue;
    Vec d=sub(sub(n->p,n->old),mul(n->carrier,1/n->load)),p=n->push;
    double f=min(1,max(0,(d.x*p.x+d.y*p.y+d.z*p.z)/max(1e-12,length2(p))));
    add(&n->old,p,f);add(&d,p,-f);
    add(&n->old,limit(d,.35*n->load),1);
  }
}

EXPORT(relax)(Knot *nodes,const Link *links,int count,int reverse){
  for(int i=0;i<count;i++){
    const Link *link=links+(reverse?count-1-i:i);
    Knot *a=nodes+link->a,*b=nodes+link->b;
    if(!a->free&&!b->free)continue;
    Vec v=sub(a->p,b->p);
    double d2=length2(v);
    // A negative stiffness marks a long yarn: it can go slack, not push.
    if(d2<1e-14||(link->k<0&&d2<=sq(link->length)))continue;
    double f=__builtin_fabs(link->k)*(1-link->length/__builtin_sqrt(d2))*(a->free&&b->free?.5:1);
    if(a->free)add(&a->p,v,-f);
    if(b->free)add(&b->p,v,f);
  }
}

static inline unsigned hash(int x,int y,int z){
  return (x*73856093u^y*19349663u^z*83492791u)&16383;
}
static inline int cell(double a,double scale){return (int)__builtin_floor(a*scale);}
static inline void insert(Knot *nodes,int id,int *bins,double scale){
  Vec p=nodes[id].p;
  int bin=hash(cell(p.x,scale),cell(p.y,scale),cell(p.z,scale));
  nodes[id].next=bins[bin];bins[bin]=id;
}
static inline void press(Knot *n,const Knot *m,Vec delta,double d){
  n->load+=__builtin_fabs(d);
  if(m->free)add(&n->carrier,m->motion,__builtin_fabs(d));
  add(&n->p,delta,d);add(&n->push,delta,d);
}

// Insert pinned knots first, then each mobile knot after separating it from
// the preceding ones. Sleeping layers can carry a load and be woken by it.
EXPORT(separate)(Knot *nodes,Sheet *sheets,int count,int *bins,double radius){
  double scale=.5/radius;
  __builtin_memset(bins,255,16384*sizeof(int));
  for(int s=0;s<count;s++)if(sheets[s].flags&NEAR){
    for(int i=sheets[s].first;i<sheets[s].end;i++)if(!nodes[i].free)insert(nodes,i,bins,scale);
  }
  for(int s=0;s<count;s++){
    int flags=sheets[s].flags;
    if(!(flags&AWAKE))continue;
    for(int i=sheets[s].first;i<sheets[s].end;i++){
      Knot *n=nodes+i;
      if(!n->free)continue;
      int x=cell(n->p.x,scale),y=cell(n->p.y,scale),z=cell(n->p.z,scale);
      double reach=max(.05,n->radius+radius+.007),limit=reach*reach+sq(.033);
      for(int a=x-1;a<=x+1;a++)for(int b=y-1;b<=y+1;b++)for(int c=z-1;c<=z+1;c++){
        for(int j=bins[hash(a,b,c)];j>=0;j=nodes[j].next){
          Knot *m=nodes+j;
          Vec delta=sub(n->p,m->p);
          double d2=length2(delta);
          if(d2>=limit)continue;
          int same=s==m->sheet,other=sheets[m->sheet].flags;
          if(same&&(((flags&ARTICLE)&&!(flags&PATTERN))||
             (__builtin_abs(n->x-m->x)<=2&&__builtin_abs(n->y-m->y)<=2)))continue;
          double r=n->radius+m->radius;
          double r2=(flags&other&TAILORED)?sq(.018):((flags|other)&ARTICLE)?r*r:
            same?max(sq(.05),min(sq(.19),r*r)):sq(r+.007)+sq(.033);
          if(d2>=r2)continue;
          if(same){
            // Do not store elastic energy in already gathered hems.
            r2=min(r2,.9*length2(sub(n->bind,m->bind)));
            if(d2>=r2)continue;
          }else if((other&SLIDING)&&!(other&AWAKE)&&((flags&MOVING)||length2(sub(n->p,n->old))>sq(.004))){
            sheets[m->sheet].disturbed=1;
          }
          double d=__builtin_sqrt(d2);
          if(d<1e-6){
            delta=sub(n->old,m->old);
            double len=__builtin_sqrt(length2(delta));
            if(len)delta=mul(delta,1/len);
          }else delta=mul(delta,1/d);
          double share=!m->free?1:same?.5:(flags&DUVET)?.23:(other&DUVET)?.77:.5;
          double depth=(__builtin_sqrt(r2)-d)*.92;
          press(n,m,delta,depth*share);
          if(m->free)press(m,n,delta,depth*(share-1));
        }
      }
      insert(nodes,i,bins,scale);
    }
  }
}

// Continuous slab test. An offset can start and end on opposite sides of a
// thin rail. Project to the entry plane, not the closest face at the end.
static inline int block(Vec *p,Vec old,const Box *box,double r,int trim){
  if((p->y>=box->hi[1]+r&&old.y>=box->hi[1]+r)||(p->y<=box->lo[1]-r&&old.y<=box->lo[1]-r)||
     (p->x>=box->hi[0]+r&&old.x>=box->hi[0]+r)||(p->x<=box->lo[0]-r&&old.x<=box->lo[0]-r)||
     (p->z>=box->hi[2]+r&&old.z>=box->hi[2]+r)||(p->z<=box->lo[2]-r&&old.z<=box->lo[2]-r))return 0;
  double a[3]={old.x,old.y,old.z},b[3]={p->x,p->y,p->z};
  double enter=-1,leave=1,nearest=__builtin_inf(),plane=0;
  int axis=-1;
  for(int i=0;i<3;i++){
    double lo=box->lo[i]-r,hi=box->hi[i]+r,face=a[i]-lo<hi-a[i]?lo:hi;
    if(a[i]<=lo||a[i]>=hi){
      double t=(face-a[i])/(b[i]-a[i]);
      if(t>enter){enter=t;axis=i;plane=face;}
    }else if(enter<0&&__builtin_fabs(a[i]-face)<nearest){
      nearest=__builtin_fabs(a[i]-face);axis=i;plane=face;
    }
    if(b[i]<lo||b[i]>hi)leave=min(leave,((b[i]<lo?lo:hi)-a[i])/(b[i]-a[i]));
    if(leave<=enter)return 0;
  }
  if(enter<0&&leave<1)return 0;
  if(trim&&enter>=0)*p=mix(*p,old,1-enter);
  if(axis==0)p->x=plane;else if(axis==1)p->y=plane;else if(axis==2)p->z=plane;
  return 1;
}
EXPORT(collide)(Knot *nodes,int count,const Box *boxes,int n){
  for(int i=0;i<count;i++){
    Knot *k=nodes+i;
    if(!k->free)continue;
    int touch=0;
    for(int j=0;j<n;j++){
      double y=k->p.y;
      block(&k->p,k->old,boxes+j,k->radius,0);
      if(y!=k->p.y)touch=1;
    }
    if(k->p.y<k->radius){k->p.y=k->radius;touch=1;}
    if(touch){k->old.y=k->p.y;k->old.x+=.46*(k->p.x-k->old.x);k->old.z+=.46*(k->p.z-k->old.z);}
  }
}

// Tailored cloth has four influences per vertex. Keep the chair contact
// math in double precision until writing the final Three.js position.
typedef struct { Box reach,box; double inverse[16],to[16]; } Rail;
typedef struct { Vec p,motion; } Influence;
_Static_assert(sizeof(Rail)==44*8 && sizeof(Influence)==6*8,"garment buffer layout");
static inline int inside(Vec p,const Box *b){
  return p.x>=b->lo[0]&&p.x<=b->hi[0]&&p.y>=b->lo[1]&&p.y<=b->hi[1]&&p.z>=b->lo[2]&&p.z<=b->hi[2];
}
static inline Vec affine(const double *m,Vec p){
  double w=1/(m[3]*p.x+m[7]*p.y+m[11]*p.z+m[15]);
  return mul((Vec){m[0]*p.x+m[4]*p.y+m[8]*p.z+m[12],
                   m[1]*p.x+m[5]*p.y+m[9]*p.z+m[13],
                   m[2]*p.x+m[6]*p.y+m[10]*p.z+m[14]},w);
}
// Mechanical contacts use the previous rail frame as well as the current
// one. Match cloth-bearing.js in double precision and constraint order.
typedef struct { Rail rail; double prior[16],moving,seat; } Support;
typedef struct { int a,b; } Seam;
_Static_assert(sizeof(Support)==62*8,"moving chair buffer layout");
static inline Vec direction(const double *m,Vec p){
  return (Vec){m[0]*p.x+m[4]*p.y+m[8]*p.z,
               m[1]*p.x+m[5]*p.y+m[9]*p.z,
               m[2]*p.x+m[6]*p.y+m[10]*p.z};
}
static inline double dot(Vec a,Vec b){return a.x*b.x+a.y*b.y+a.z*b.z;}
static inline void foldEdge(Knot *a,Knot *b,const Support *support){
  const Rail *r=&support->rail;
  if(!inside(a->p,&r->reach)&&!inside(b->p,&r->reach))return;
  const double margin=.0048;
  Vec u=affine(r->inverse,a->p),v=affine(r->inverse,b->p);
  double from[3]={u.x,u.y,u.z},to[3]={v.x,v.y,v.z},start=0,end=1;
  for(int i=0;i<3;i++){
    double x=from[i],y=to[i],lo=r->box.lo[i]-margin,hi=r->box.hi[i]+margin;
    if((x<=lo&&y<=lo)||(x>=hi&&y>=hi))return;
    if(x<lo||x>hi)start=max(start,((x<lo?lo:hi)-x)/(y-x));
    if(y<lo||y>hi)end=min(end,((y<lo?lo:hi)-x)/(y-x));
    if(start>=end)return;
  }
  double t=.5*(start+end),s=1-t;
  Vec prior=affine(support->prior,mix(a->old,b->old,t)),p=mix(u,v,t),before=p;
  if(!block(&p,prior,&r->box,margin,0))return;
  Vec fix=mul(direction(r->to,sub(p,before)),1/(s*s+t*t));
  add(&a->p,fix,s);add(&b->p,fix,t);
}
EXPORT(fold)(Knot *nodes,const Seam *edges,int count,const Support *supports,int n){
  for(int j=0;j<n;j++)for(int i=0;i<count;i++)
    foldEdge(nodes+edges[i].a,nodes+edges[i].b,supports+j);
}
EXPORT(chair)(Knot *nodes,int count,const Support *supports,int n,int final){
  for(int i=0;i<count;i++){
    Knot *k=nodes+i;
    if(!k->free)continue;
    for(int j=0;j<n;j++){
      const Support *support=supports+j;
      const Rail *r=&support->rail;
      if(!support->moving&&!inside(k->p,&r->reach)&&!inside(k->old,&r->reach))continue;
      Vec p=affine(r->inverse,k->p),prior=affine(support->prior,k->old),before=p;
      if(!block(&p,prior,&r->box,k->radius,0))continue;
      if(final){
        Vec fix=sub(p,before);
        double depth=__builtin_sqrt(length2(fix));
        int seat=support->seat&&fix.y>0;
        if(depth>0){
          fix=mul(fix,1/depth);
          Vec delta=sub(p,prior);
          add(&delta,fix,-dot(delta,fix));
          p=sub(p,limit(delta,depth*(seat?.94:.18)));
          Vec carry=sub(p,prior);
          delta=mul(fix,dot(carry,fix));
          add(&delta,sub(carry,delta),seat?.37:.04);
          add(&k->old,direction(r->to,delta),1);
        }
      }
      k->p=affine(r->to,p);
    }
  }
}

// Match bearing.fit, including the rounded transition around a chair edge.
static inline Vec fitRail(Vec p,Vec anchor,const Rail *r){
  if(!inside(p,&r->reach)&&!inside(anchor,&r->reach))return p;
  Vec q=affine(r->inverse,p),prior=affine(r->inverse,anchor);
  int touched=block(&q,prior,&r->box,.0012,1);
  const double *lo=r->box.lo,*hi=r->box.hi;
  double x=min(q.x-lo[0],hi[0]-q.x),y=min(q.y-lo[1],hi[1]-q.y),z=min(q.z-lo[2],hi[2]-q.z);
  double edge=max(min(x,y),min(max(x,y),z));
  if(edge<.045&&min(min(x,y),z)>-.008){
    double t=max(0,(edge-.011)/(.045-.011)),radius=.008-.0068*(t*t*(3-2*t));
    Vec fix={min(hi[0],max(lo[0],q.x)),min(hi[1],max(lo[1],q.y)),min(hi[2],max(lo[2],q.z))};
    Vec d=sub(q,fix);
    double len2=length2(d);
    if(len2<radius*radius){
      if(len2)add(&fix,mul(d,1/__builtin_sqrt(len2)),radius);
      return affine(r->to,fix);
    }
  }
  return touched?affine(r->to,q):p;
}
EXPORT(garment)(float *xyz,int count,const unsigned short *ids,const float *weights,
                const Influence *nodes,const Rail *rails,int n,Box *bounds){
  Vec lo={__builtin_inf(),__builtin_inf(),__builtin_inf()},hi=mul(lo,-1);
  for(int i=0;i<count;i++){
    float *v=xyz+3*i;
    Vec p={v[0],v[1],v[2]},anchor={0};
    for(int j=4*i;j<4*i+4;j++){
      const Influence *node=nodes+ids[j];
      add(&p,node->motion,weights[j]);
      add(&anchor,node->p,weights[j]);
    }
    for(int j=0;j<n;j++)p=fitRail(p,anchor,rails+j);
    v[0]=p.x;v[1]=max(.002,p.y);v[2]=p.z;
    lo.x=min(lo.x,v[0]);lo.y=min(lo.y,v[1]);lo.z=min(lo.z,v[2]);
    hi.x=max(hi.x,v[0]);hi.y=max(hi.y,v[1]);hi.z=max(hi.z,v[2]);
  }
  *bounds=(Box){{lo.x,lo.y,lo.z},{hi.x,hi.y,hi.z}};
}

// The two grid faces share UVs. Blend each row of affine transforms once;
// split piping outside the grids instead uses the vertex's own UV pair.
static inline void blend(double *line,const double *pose,int stride,int n,double t){
  for(int i=0;i<n;i++)line[i]=pose[i]+t*(pose[i+stride]-pose[i]);
}
static inline void deform(float *p,const double *line,double s){
  double x=p[0],y=p[1],z=p[2];
  for(int k=0;k<3;k++,line+=4){
    double left=line[0]*x+line[1]*y+line[2]*z+line[3];
    double right=line[12]*x+line[13]*y+line[14]*z+line[15];
    p[k]=left+s*(right-left);
  }
}
EXPORT(skin)(float *xyz,int count,int cols,int layer,int w,const unsigned short *cells,const float *u,const float *v,
             const double *poses,double *line){
  int stride=12*w;
  for(int first=0;first<layer;first+=cols){
    int row=cells[first]/w;
    blend(line,poses+row*stride,stride,stride,v[first]);
    for(int i=first;i<first+cols;i++){
      const double *m=line+12*(cells[i]-row*w);
      deform(xyz+3*i,m,u[i]);deform(xyz+3*(i+layer),m,u[i+layer]);
    }
  }
  for(int i=2*layer;i<count;i++){
    blend(line,poses+12*cells[i],stride,24,v[i]);deform(xyz+3*i,line,u[i]);
  }
}
EXPORT(support)(float *xyz,int count,int w,const unsigned short *cells,const float *u,const float *v,
                const Vec *nodes,const Box *box){
  for(int i=0;i<count;i++){
    float *p=xyz+3*i;
    if(p[1]>box->hi[1]+.0012)continue;
    int a=cells[i],b=a+w;
    Vec before=mix(mix(nodes[a],nodes[a+1],u[i]),mix(nodes[b],nodes[b+1],u[i]),v[i]);
    Vec point={p[0],p[1],p[2]};
    block(&point,before,box,.0012,0);
    p[0]=point.x;p[1]=point.y;p[2]=point.z;
  }
}
EXPORT(clampFloor)(float *xyz,int count){
  for(int i=0;i<count;i++)if(xyz[3*i+1]<.002)xyz[3*i+1]=.002;
}

// Compute both windings after inter-layer contact and collect the exact
// bounds in the same pass. Collapsed grid points keep the authored normal.
__attribute__((export_name("shade"))) int shade(const float *xyz,float *out,int count,int cols,int rows,Box *box,int *flat){
  Vec lo={__builtin_inf(),__builtin_inf(),__builtin_inf()},hi=mul(lo,-1);
  int collapsed=0,layer=cols*rows;
  for(int i=0;i<count;i++){
    const float *p=xyz+3*i;
    lo.x=min(lo.x,p[0]);lo.y=min(lo.y,p[1]);lo.z=min(lo.z,p[2]);
    hi.x=max(hi.x,p[0]);hi.y=max(hi.y,p[1]);hi.z=max(hi.z,p[2]);
    if(i>=2*layer)continue;
    int x=i%cols,y=i%layer;
    const float *l=x?p-3:p,*r=x+1<cols?p+3:p,*t=y>=cols?p-3*cols:p,*b=y<layer-cols?p+3*cols:p;
    double ax=(double)r[0]-l[0],ay=(double)r[1]-l[1],az=(double)r[2]-l[2];
    double bx=(double)b[0]-t[0],by=(double)b[1]-t[1],bz=(double)b[2]-t[2];
    Vec n={ay*bz-az*by,az*bx-ax*bz,ax*by-ay*bx};
    double d2=length2(n);
    if(d2<1e-18){flat[collapsed++]=i;continue;}
    n=mul(n,(i<layer?-1:1)/__builtin_sqrt(d2));
    out[3*i]=n.x;out[3*i+1]=n.y;out[3*i+2]=n.z;
  }
  *box=(Box){{lo.x,lo.y,lo.z},{hi.x,hi.y,hi.z}};
  return collapsed;
}
