import pybullet as p
import time
import pybullet_data
import math
from collections import namedtuple
# from attrdict import AttrDict

# 连接物理模拟
physicsClient = p.connect(p.GUI) 
p.setAdditionalSearchPath(pybullet_data.getDataPath())# 
p.setGravity(0,0,-9.81)


#转变视角
p.resetDebugVisualizerCamera(cameraDistance=2,cameraYaw=0,cameraPitch=-40,cameraTargetPosition=[0.5,-0.9,0.5])


# planeId = p.loadURDF("plane.urdf")    #地面
robotId = p.loadURDF(r"F:\Robot\URDF_robot\ur5_urdf\ur5.urdf",useFixedBase = True)  #机器人


#机器人起始位姿设定
robotStartPos = [0,0,0]
robotStartOrientation = p.getQuaternionFromEuler([0,0,0])
p.resetBasePositionAndOrientation(robotId,robotStartPos,robotStartOrientation)


p.setRealTimeSimulation(1)

while True:
     pass
p.disconnect()

