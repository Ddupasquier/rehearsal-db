#!/usr/bin/env python3
"""Render edited, source-labelled Rehearsal execution highlights.

All outcome values come from the retained execution evidence. This is an
editorial video, not a fabricated screen recording or product UI.
"""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont
import json, math, subprocess, textwrap, sys

ROOT = Path(__file__).resolve().parent
OUT = ROOT / 'media'
OUT.mkdir(exist_ok=True)
CI = json.loads((ROOT / 'evidence/ci-demo-scene-inputs.json').read_text())
SQLITE = json.loads((ROOT / 'evidence/sqlite-summary.json').read_text())
PG = CI['observedEvidence'][0]
SB = CI['observedEvidence'][1]

assert PG['sameMigrationControls'][0]['outcome'] == 'passed'
assert PG['sameMigrationControls'][1]['outcome'] == 'migration_candidate_failure'
assert SQLITE['populatedDatabase']['exitCode'] == 7
assert SQLITE['applicationProof']['result']['status'] == 'success'
assert SQLITE['approval']['changed'] and SQLITE['integrity']['sourceUnchanged']
assert SQLITE['integrity']['baselineUnchanged']

FONT = Path('/usr/share/fonts/truetype/open-sans')
MONO = Path('/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf')
COL = dict(bg='#F1F5F2', ink='#1C2A34', secondary='#526570', green='#287B5C',
           mint='#68D6AA', light='#FFFFFF', border='#D7E2DA', navy='#172A31',
           pale='#E0EFE6', red='#B9453D', redbg='#F9E8E3', muted='#B3C5BE')
DUR = [5, 8, 7, 9, 10, 9, 7, 5]
CAPTIONS = [
    'Meet Rehearsal: test database changes against existing data and migration history.',
    'PostgreSQL: the same candidate passes with an empty widgets table and fails with one NULL-bearing widget.',
    'Reviewed backfill: one widget row retained; the fixture HTTP and database checks passed.',
    'SQL, Auth data and Storage checks passed. The configured application proof command was synthetic.',
    'Recorded on Linux x64. SQLite qualification: macOS arm64 / Node 24.21.0 / SQLite 3.53.4.',
    'Reviewed default + reset: app checks passed. Separate known issue: SQLite table rename/rebuild (#257).',
    'Prisma, Drizzle and VS Code are documented capabilities here; the execution examples shown use SQL migrations.',
    'Try your supported workflow. Tell me where setup gets confusing.'
]

def ff(cmd):
    p=subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    if p.returncode:
        raise RuntimeError(p.stderr.decode(errors='replace')[-4000:])

def font(size, weight='regular'):
    file = MONO if weight == 'mono' else FONT / ('OpenSans-Bold.ttf' if weight == 'bold' else 'OpenSans-Regular.ttf')
    return ImageFont.truetype(str(file), int(size))

class Canvas:
    def __init__(self, portrait=False):
        self.portrait = portrait
        self.w, self.h = (1080, 1350) if portrait else (1920, 1080)
        self.pad = 66 if portrait else 104
        self.im = Image.new('RGB', (self.w, self.h), COL['bg'])
        self.d = ImageDraw.Draw(self.im)
        self.bounds = []

    def text(self, xy, value, size=36, weight='regular', fill=None, width=None, spacing=1.32):
        f = font(size, weight)
        x, y = xy
        maxwidth = width or (self.w - self.pad - x)
        lines = []
        for line in str(value).split('\n'):
            if not line:
                lines.append('')
                continue
            current = ''
            for word in line.split(' '):
                attempt = (current + ' ' + word).strip()
                if self.d.textlength(attempt, font=f) > maxwidth and current:
                    lines.append(current)
                    current = word
                else:
                    current = attempt
            lines.append(current)
        for line in lines:
            if self.d.textlength(line, font=f) > maxwidth + 1:
                raise ValueError(f'Unbreakable text overflow: {line}')
            box = self.d.textbbox((x,y),line,font=f)
            if box[2] > self.w - 20 or box[3] > self.h - 15:
                raise ValueError(f'Text outside canvas: {line}, {box}')
            self.d.text((x,y),line,font=f,fill=fill or COL['ink'])
            y += int(size * spacing)
        return y

    def rect(self, xy, fill, radius=22, outline=None):
        self.d.rounded_rectangle(xy, radius, fill=fill, outline=outline, width=2)

    def label(self, xy, value, fill=None):
        return self.text(xy,value,24 if self.portrait else 27,'bold',fill or COL['green'],spacing=1.2)

    def pill(self, xy, value, kind='green', size=None):
        size = size or (27 if self.portrait else 31)
        f = font(size,'bold')
        width = self.d.textlength(value,font=f) + 40
        x,y = xy
        bg,fg = (COL['redbg'],COL['red']) if kind=='red' else (COL['pale'],COL['green'])
        self.rect((x,y,x+width,y+size+28),bg,18)
        self.text((x+20,y+9),value,size,'bold',fg,width=width-38,spacing=1)
        return width

    def header(self, scene):
        p=self.pad
        mark=OUT/'logo-mark.png'
        if mark.exists():
            logo=Image.open(mark).convert('RGBA')
            logo.thumbnail((70,70) if self.portrait else (76,76))
            self.im.paste(logo,(p,42),logo)
        self.text((p+92,46),'rehearsal',40 if self.portrait else 45,'bold')
        header_label = 'DOCUMENTED CAPABILITIES' if scene == 6 else 'EDITED EXECUTION HIGHLIGHTS'
        self.text((p+94,101),header_label,16 if self.portrait else 21,'bold',COL['secondary'])
        self.text((self.w-p-100,62),f'{scene+1:02d} / 08',23,'mono',COL['secondary'],width=105)
        self.d.line((p,157,self.w-p,157),fill=COL['border'],width=2)

    def footer(self, scene, source):
        p=self.pad
        caption_y = 1164 if self.portrait else 891
        self.d.line((p,caption_y-23,self.w-p,caption_y-23),fill=COL['border'],width=2)
        self.text((p,caption_y),CAPTIONS[scene],28 if self.portrait else 31,'regular',COL['ink'],spacing=1.28)
        sy = 1270 if self.portrait else 1014
        self.text((p,sy),source,16 if self.portrait else 20,'regular',COL['secondary'],spacing=1.2)
        length=(self.w-2*p-7*8)/8
        for i in range(8):
            x=p+i*(length+8)
            self.d.rounded_rectangle((x,self.h-20,x+length,self.h-14),3,fill=COL['green'] if i<=scene else COL['border'])

    def title(self, kicker, title, size=None):
        y=self.label((self.pad,192),kicker)
        return self.text((self.pad,y+25),title,size or (58 if self.portrait else 77),'bold',spacing=1.16)

    def check(self, y, text, size):
        x=self.pad
        self.d.line([(x+2,y+size*.64),(x+size*.20,y+size*.84),(x+size*.55,y+size*.25)],fill=COL['green'],width=4)
        return self.text((x+size*.88,y),text,size,'bold',COL['green'],spacing=1.2)

    def code(self, x,y,w,lines,small=False,title='SQL FROM THE FIXTURE'):
        fs=(24 if small else 27) if self.portrait else (29 if small else 33)
        # Plan all line wraps before selecting the panel height.
        f=font(fs,'mono')
        rendered=[]
        for line in lines:
            current=''
            for word in line.split(' '):
                candidate=(current+' '+word).strip()
                if self.d.textlength(candidate,font=f)>w-62 and current:
                    rendered.append(current);current=word
                else:current=candidate
            rendered.append(current)
        height=82+len(rendered)*int(fs*1.5)+24
        self.rect((x,y,x+w,y+height),COL['navy'],24)
        self.text((x+30,y+21),title,18 if self.portrait else 21,'bold',COL['muted'],width=w-60)
        cy=y+72
        for line in rendered:
            self.text((x+30,cy),line,fs,'mono',COL['mint'] if "DEFAULT" in line.upper() or line.startswith('PASS') else '#F2F8F5',width=w-60,spacing=1)
            cy+=int(fs*1.5)
        return y+height

    def outcomes(self,y,left,right):
        p=self.pad
        if self.portrait:
            cw=self.w-2*p
            for idx,(top,bottom,status) in enumerate([left,right]):
                cy=y+idx*159
                self.rect((p,cy,p+cw,cy+137),COL['light'],22,COL['border'])
                self.text((p+28,cy+20),top,30,'bold',width=cw-260)
                self.text((p+28,cy+75),bottom,25,'regular',COL['secondary'],width=cw-260)
                self.pill((p+cw-235,cy+40),status,'red' if status!='PASS' else 'green',25)
            return y+296
        gap=32; cw=(self.w-2*p-gap)/2
        for idx,(top,bottom,status) in enumerate([left,right]):
            x=p+idx*(cw+gap)
            self.rect((x,y,x+cw,y+190),COL['light'],24,COL['border'])
            self.text((x+33,y+28),top,39,'bold',width=cw-66)
            self.text((x+33,y+102),bottom,30,'regular',COL['secondary'],width=cw-270)
            self.pill((x+cw-223,y+101),status,'red' if status!='PASS' else 'green',27)
        return y+190

def scene(index, portrait):
    c=Canvas(portrait);c.header(index);p=c.pad;w=c.w-2*p
    ci_source='CI · 28 Nov 2026 · source-packed Core 2.3.1 · 27d17d5'
    sqlite_source='Recorded: Core 2.3.0 · Node 24.21.0 / SQLite 3.53.4 · Linux x64'
    if index==0:
        y=c.title('DATABASE + MIGRATION TESTING','Same migration.\nDifferent data.\nDifferent result.' if portrait else 'Same migration.\nDifferent data. Different result.',65 if portrait else 91)
        y+=45
        for name in ['PostgreSQL','Supabase','SQLite']:
            if portrait:
                c.pill((p,y),name,size=35);y+=83
            else:
                x=p+['PostgreSQL','Supabase','SQLite'].index(name)*350
                c.pill((x,y),name,size=37)
        c.text((p,1006 if portrait else 768),'Synthetic data. Actual execution. Clear sources.',28 if portrait else 36,'regular',COL['secondary'])
        source='Product scope: published capability catalog · execution sources labelled in each section'
    elif index==1:
        y=c.title('POSTGRESQL · SQL MIGRATIONS','The empty table\nmisses the problem.' if portrait else 'The empty table misses the problem.')
        y=c.code(p,y+35,w,[PG['sql']],title='ACTUAL CANDIDATE SQL')
        y=c.outcomes(y+31,('Empty widgets table','0 widgets · 0 NULLs','PASS'),('Populated widgets table','1 widget · 1 NULL','FAIL'))
        c.text((p,y+29),'Same SQL. Existing data changes the outcome.',27 if portrait else 34,'bold',COL['secondary'])
        source=ci_source+' · SQL fixture, not native ORM footage'
    elif index==2:
        y=c.title('POSTGRESQL · REVIEWED CORRECTION','Backfill. Review.\nRehearse again.' if portrait else 'Backfill. Review. Rehearse again.')
        y=c.code(p,y+30,w,PG['correctionSql'].splitlines(),small=True,title='CORRECTED SYNTHETIC MIGRATION')
        y+=30
        items=['Fixture HTTP + database checks passed','Existing widget row retained','NOT NULL constraint verified']
        for item in items:
            c.check(y,item,29 if portrait else 37);y+=57 if portrait else 66
        source=ci_source+' · changed approval digest · baseline preserved'
    elif index==3:
        y=c.title('SUPABASE · LOCAL STACK','Database, Auth data\nand Storage.' if portrait else 'Database, Auth data and Storage.')
        y+=35
        rows=[('Migration failure recovery','SQLSTATE 42601 + 23502'),('Fixture checks passed','SQL · Auth data · Storage'),('Application readiness','Local HTTP server returned 200')]
        for a,b in rows:
            h=150 if portrait else 123
            c.rect((p,y,p+w,y+h),COL['light'],22,COL['border'])
            c.text((p+30,y+19),a,31 if portrait else 37,'bold')
            c.text((p+30,y+77),b,25 if portrait else 29,'regular',COL['secondary'])
            y+=h+20
        c.text((p,y+5),'Proof command: synthetic fixture output.',25 if portrait else 31,'bold',COL['secondary'])
        source=ci_source+' · fixture data checks; external provider sign-in not demonstrated'
    elif index==4:
        y=c.title('SQLITE · OWNED LOCAL FILE','Existing rows\nstill matter.' if portrait else 'Existing rows still matter.')
        y=c.code(p,y+25,w,['ALTER TABLE accounts','ADD COLUMN status TEXT NOT NULL;'],small=portrait,title='ACTUAL FAILING SQLITE MIGRATION')
        y=c.outcomes(y+25,('Direct SQLite control','0 accounts · in memory','PASS'),('Rehearsal baseline','3 accounts · sanitized','FAIL'))
        c.text((p,y+24),'SQLITE_OPERATION_FAILED',25 if portrait else 32,'mono',COL['red'])
        source=sqlite_source+' · same schema + candidate; empty control runs SQL directly'
    elif index==5:
        y=c.title('SQLITE · FIX + REAL APP PROOF','Give existing rows\na reviewed value.' if portrait else 'Give existing rows a reviewed value.')
        y=c.code(p,y+23,w,["ALTER TABLE accounts", "ADD COLUMN status TEXT NOT NULL DEFAULT 'active';"],small=True,title='CORRECTED MIGRATION · NEW APPROVAL DIGEST')
        y+=24
        checks=['HTTP API returns all 3 accounts','Existing accounts receive status=active','NOT NULL rejects a new null value','Reviewed email replacements preserved']
        for item in checks:
            y=c.check(y,item,25 if portrait else 34)+14
        c.text((p,y+10),'Source and baseline checksums unchanged.',24 if portrait else 30,'regular',COL['secondary'])
        source=sqlite_source+' · source + baseline hashes unchanged · rename fix unreleased'
    elif index==6:
        y=c.title('DOCUMENTED WORKFLOWS','Choose your workflow.')
        y+=38
        items=[('SQL','Reviewed migration files'),('Prisma','Pinned native PostgreSQL integration'),('Drizzle','Pinned native PostgreSQL integration')]
        if portrait:
            for a,b in items:
                c.rect((p,y,p+w,y+136),COL['light'],22,COL['border'])
                c.text((p+27,y+16),a,38,'bold')
                c.text((p+27,y+77),b,25,'regular',COL['secondary'])
                y+=155
        else:
            cw=(w-48)/3
            for i,(a,b) in enumerate(items):
                x=p+i*(cw+24)
                c.rect((x,y,x+cw,y+218),COL['light'],22,COL['border'])
                c.text((x+30,y+23),a,50,'bold')
                c.text((x+30,y+108),b,30,'regular',COL['secondary'],width=cw-60)
            y+=269
        c.text((p,y+10),'Free CLI  +  Free VS Code Starter preview',33 if portrait else 48,'bold',COL['green'])
        c.text((p,y+105 if portrait else y+100),'PostgreSQL · Supabase · scoped SQLite files',27 if portrait else 35,'regular',COL['secondary'])
        c.text((p,y+159 if portrait else y+159),'Broader targets + hosted runs: planned.',24 if portrait else 27,'regular',COL['secondary'])
        source='Published Core 2.3.1 + Starter 0.1.30 · platform and toolchain limits: capabilities guide'
    else:
        y=c.title('LOOKING FOR PRACTICAL FEEDBACK','Try a rehearsal.\nTell me where\nit gets stuck.' if portrait else 'Try a rehearsal.\nTell me where it gets stuck.',65 if portrait else 88)
        y+=48
        c.label((p,y),'START HERE');y+=49
        c.text((p,y),'ddupasquier.github.io/rehearsal-db/',30 if portrait else 44,'bold',COL['green'])
        y+=110
        c.label((p,y),'LEAVE FEEDBACK');y+=49
        c.text((p,y),'github.com/Ddupasquier/rehearsal-db/issues/256',24 if portrait else 36,'regular',COL['ink'])
        source='Rehearsal by Dylan Dupasquier · reviewed execution evidence and source notes accompany the video'
    c.footer(index,source)
    return c.im

def srt_time(sec):
    ms=round(sec*1000)
    return f'{ms//3600000:02}:{ms//60000%60:02}:{ms//1000%60:02},{ms%1000:03}'

def main():
    if not (ROOT/'audio/Rehearsal_Lofi_Background.wav').exists():
        raise FileNotFoundError('Generate the soundtrack first: see reproduction/README.md')
    logo=ROOT/'assets/logo-mark.svg'
    if not (OUT/'logo-mark.png').exists():
        sys.path.insert(0,str(ROOT/'renderer-deps'))
        import cairosvg
        cairosvg.svg2png(url=str(logo),write_to=str(OUT/'logo-mark.png'),output_width=160,output_height=160)
    manifests=[]
    for portrait in [False,True]:
        kind='Portrait' if portrait else 'Landscape'
        size=(1080,1350) if portrait else (1920,1080)
        work=OUT/kind.lower();work.mkdir(exist_ok=True)
        images=[]
        for i,dur in enumerate(DUR):
            im=scene(i,portrait);png=work/f'scene-{i+1:02d}.png';im.save(png);images.append(im)
            clip=work/f'scene-{i+1:02d}.mp4'
            ff(['ffmpeg','-y','-loop','1','-framerate','24','-i',str(png),'-t',str(dur),
                '-vf',f"fade=t=in:st=0:d=0.16,fade=t=out:st={dur-0.16}:d=0.16,format=yuv420p",
                '-c:v','libx264','-preset','fast','-crf','20','-maxrate','1400k','-bufsize','2800k',
                '-an','-movflags','+faststart',str(clip)])
        concat=work/'concat.txt'
        concat.write_text('\n'.join(f"file '{(work/f'scene-{i+1:02d}.mp4').resolve()}'" for i in range(8)))
        final_output=OUT/f'Rehearsal_Demo_{kind}.mp4'
        music=ROOT/'audio/Rehearsal_Lofi_Background.wav'
        output=work/'overview-silent.mp4' if music.exists() else final_output
        ff(['ffmpeg','-y','-f','concat','-safe','0','-i',str(concat),'-c','copy','-movflags','+faststart',
            '-metadata','title=Rehearsal — actual execution highlights',
            '-metadata','comment=Edited PostgreSQL/Supabase CI evidence and local SQLite execution. Source labels are burned into each scene.',str(output)])
        if music.exists():
            ff(['ffmpeg','-y','-i',str(output),'-i',str(music),'-map','0:v:0','-map','1:a:0',
                '-c:v','copy','-c:a','aac','-b:a','192k','-ar','48000','-t',str(sum(DUR)),
                '-movflags','+faststart','-metadata','title=Rehearsal — reviewed execution highlights',
                '-metadata','comment=Edited execution evidence; original synthesized lo-fi instrumental; exact execution and support scopes shown on screen.',str(final_output)])
        thumb=(360,450) if portrait else (480,270)
        sheet=Image.new('RGB',(thumb[0]*2,thumb[1]*4),'white')
        for i,im in enumerate(images):
            sm=im.resize(thumb,Image.Resampling.LANCZOS);sheet.paste(sm,((i%2)*thumb[0],(i//2)*thumb[1]))
        sheet.save(OUT/f'QA_{kind}.jpg',quality=94)
        manifests.append(dict(file=final_output.name,width=size[0],height=size[1],seconds=sum(DUR),bytes=final_output.stat().st_size))
    t=0;srt=[]
    for i,(duration,text) in enumerate(zip(DUR,CAPTIONS)):
        srt.extend([str(i+1),f'{srt_time(t)} --> {srt_time(t+duration)}',text,'']);t+=duration
    (OUT/'Rehearsal_Demo_Captions.srt').write_text('\n'.join(srt))
    (OUT/'render-manifest.json').write_text(json.dumps({'videos':manifests,'captioned':True,'audio':'Original synthesized lo-fi instrumental, -23 LUFS stereo master' if (ROOT/'audio/Rehearsal_Lofi_Background.wav').exists() else 'silent','render':'Edited execution highlights; documented capability card is labelled separately','ci':CI['sourceRun'],'sqlite':'Recorded Core 2.3.0 on Linux x64; qualification remains macOS arm64 / Node 24.21.0 / SQLite 3.53.4','currentPublished':{'core':'2.3.1','starter':'0.1.30'}},indent=2))
    print(json.dumps(manifests,indent=2))

if __name__=='__main__':main()
